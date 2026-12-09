import { createHash, randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  Cause,
  Config,
  ConfigProvider,
  Console,
  Context,
  Effect,
  Graph,
  Layer,
  ManagedRuntime,
  Option,
  Redacted,
  Schedule,
  Schema,
} from "effect";
import { TraceRecordJsonSchema, type TraceRecord, type TraceStorageMode } from "./contracts.js";
import {
  BlobStorageError,
  InvalidSessionIdError,
  LocalFsStorageError,
  TraceDecodeError,
  TraceNotFoundError,
  type TraceStorageError,
} from "./errors.js";
import { buildCounterfactualFork } from "./fork.js";
import { buildTrace, jsonBytes } from "./trace-builder.js";

// ---------------------------------------------------------------------------
// Sample traces
// ---------------------------------------------------------------------------

const SAMPLE_PARENT = buildTrace({
  sessionId: "sample-lisbon-trip-context-bloat",
  title: "Lisbon trip planner: flaky flights API + review bloat",
  agentName: "showcase",
  model: "openai/gpt-6-luna-fast",
  createdAt: "2026-11-30T17:04:12.000Z",
  isSample: true,
  scenarioTag: "flaky-tool+context-bloat",
  userPrompts: [
    "Plan a 3-day Lisbon trip from SFO leaving Dec 18. I want bookable flight options and a well-reviewed boutique hotel in Alfama.",
  ],
  assistantReplies: [
    "I couldn't finish the itinerary: loading every Alfama hotel review overflowed my context window. I did find TAP flight TP236 (SFO→LIS, nonstop, $842) but never got to compose the plan.",
  ],
  steps: [
    {
      name: "search_flights",
      input: { origin: "SFO", destination: "LIS", departDate: "2026-12-18", cabin: "economy" },
      error: "UpstreamTimeoutError: flights-api did not respond within 10000ms (attempt 1)",
      durationMs: 10_012,
    },
    {
      name: "search_flights",
      input: { origin: "SFO", destination: "LIS", departDate: "2026-12-18", cabin: "economy" },
      error: "UpstreamTimeoutError: flights-api did not respond within 10000ms (attempt 2)",
      durationMs: 10_007,
    },
    {
      name: "search_flights",
      input: { origin: "SFO", destination: "LIS", departDate: "2026-12-18", cabin: "economy" },
      output: {
        flights: [
          {
            id: "TP236",
            carrier: "TAP Air Portugal",
            depart: "2026-12-18T19:05:00-08:00",
            arrive: "2026-12-19T15:25:00+00:00",
            stops: 0,
            priceUsd: 842,
          },
          {
            id: "UA8761/LH1166",
            carrier: "United + Lufthansa",
            depart: "2026-12-18T13:40:00-08:00",
            arrive: "2026-12-19T17:55:00+00:00",
            stops: 1,
            priceUsd: 768,
          },
        ],
      },
      durationMs: 2_140,
    },
    {
      name: "fetch_hotel_reviews",
      input: { city: "Lisbon", neighborhood: "Alfama", limit: 500 },
      output: {
        hotel: "Memmo Alfama",
        totalReviews: 2_381,
        returned: 500,
        reviews: [
          { rating: 5, text: "Rooftop pool with the best view of the Tagus. Staff remembered our names." },
          { rating: 4, text: "Beautiful rooms, but the hill up from Baixa is steep with luggage." },
          { rating: 5, text: "Quiet at night despite being steps from the fado bars." },
        ],
        _preview: "497 more reviews elided from this preview; 684 KB entered model context.",
      },
      bytesInContext: 684_212,
      durationMs: 3_890,
    },
    {
      name: "fetch_hotel_reviews",
      input: { city: "Lisbon", neighborhood: "Alfama", limit: 500, page: 2 },
      output: {
        hotel: "Memmo Alfama",
        totalReviews: 2_381,
        returned: 500,
        page: 2,
        _preview: "500 reviews elided from this preview; 703 KB entered model context.",
      },
      bytesInContext: 702_948,
      durationMs: 4_105,
    },
    {
      name: "compose_itinerary",
      input: { days: 3, flightId: "TP236", hotel: "Memmo Alfama" },
      error: "context_length_exceeded: the prompt exceeds the model's 272,000-token context window",
      durationMs: 1,
    },
  ],
});

const SAMPLE_FORK_BASE = buildCounterfactualFork(
  SAMPLE_PARENT,
  {
    branchStepIndex: 3,
    overrideToolName: "fetch_hotel_reviews",
    overrideToolOutput: {
      hotel: "Memmo Alfama",
      rating: 4.7,
      totalReviews: 2_381,
      themes: [
        "Rooftop pool and Tagus views (mentioned in 61% of reviews)",
        "Attentive, personal staff",
        "Quiet nights despite the central location",
        "Steep walk from Baixa; take a taxi with luggage",
        "Small standard rooms; book a Deluxe for space",
      ],
    },
    injectedSteering: "Summarize hotel reviews into at most 5 themes; never request more than 20 raw reviews.",
    title: "Fork: summarized reviews instead of 1,000 raw ones",
  },
  {
    sessionId: "sample-lisbon-trip-context-bloat--fork-summarized",
    now: new Date("2026-11-30T17:21:40.000Z"),
    isSample: true,
    reply:
      "Here's your 3-day Lisbon plan. Fly TAP TP236 nonstop (SFO 19:05 → LIS 15:25 next day, $842). Stay at Memmo Alfama (4.7★ across 2,381 reviews: rooftop pool with Tagus views and attentive staff; take a taxi up the hill with luggage). Day 1: Alfama, São Jorge Castle, fado in the evening. Day 2: Belém and the Jerónimos Monastery. Day 3: Sintra day trip.",
  },
);

const SAMPLE_ITINERARY = {
  days: [
    { day: 1, plan: ["Alfama walking tour", "São Jorge Castle", "Fado dinner at Clube de Fado"] },
    { day: 2, plan: ["Belém Tower", "Jerónimos Monastery", "Pastéis de Belém"] },
    { day: 3, plan: ["Sintra: Pena Palace", "Quinta da Regaleira"] },
  ],
  flightId: "TP236",
  hotel: "Memmo Alfama",
};

// The simulator marks the recovered compose step with a generic note; the sample shows its real output.
const SAMPLE_FORK: TraceRecord = {
  ...SAMPLE_FORK_BASE,
  toolCalls: SAMPLE_FORK_BASE.toolCalls.map((call) =>
    call.name === "compose_itinerary"
      ? { ...call, output: SAMPLE_ITINERARY, bytesInContext: jsonBytes(SAMPLE_ITINERARY) }
      : call,
  ),
};

/** Two linked sample traces: a failing parent and the counterfactual fork that fixes it. */
export const SAMPLE_TRACES: readonly TraceRecord[] = Object.freeze([SAMPLE_PARENT, SAMPLE_FORK]);


// ---------------------------------------------------------------------------
// Redaction
// ---------------------------------------------------------------------------

export const REDACTED = "[REDACTED]";

const normalizeKey = (key: string) => key.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * Returns a deep copy of `value` with the values of sensitive keys replaced by
 * `[REDACTED]`. Keys match case-insensitively, ignoring `-` and `_`, either
 * exactly or as a suffix: `token` redacts `accessToken` and `x-api-token`.
 * Effect `Redacted` values are secrets by construction, so they are replaced
 * wherever they appear, whatever their key.
 */
export function redactValue(value: unknown, redactKeys: readonly string[]): unknown {
  const keys = redactKeys.map(normalizeKey).filter(Boolean);
  if (keys.length === 0) return Redacted.isRedacted(value) ? REDACTED : value;
  const isSensitive = (key: string) => {
    const k = normalizeKey(key);
    return keys.some((r) => k === r || k.endsWith(r));
  };
  const seen = new WeakSet<object>();
  const walk = (v: unknown, depth: number): unknown => {
    if (v === null || typeof v !== "object") return v;
    if (Redacted.isRedacted(v)) return REDACTED;
    if (depth > 64 || seen.has(v)) return "[Circular]";
    seen.add(v);
    try {
      if (Array.isArray(v)) return v.map((item) => walk(item, depth + 1));
      const proto = Object.getPrototypeOf(v);
      if (proto !== Object.prototype && proto !== null) return v;
      const out: Record<string, unknown> = {};
      for (const [key, inner] of Object.entries(v)) {
        out[key] = isSensitive(key) ? REDACTED : walk(inner, depth + 1);
      }
      return out;
    } finally {
      seen.delete(v);
    }
  };
  return walk(value, 0);
}

function redactTrace(trace: TraceRecord, redactKeys: readonly string[]): TraceRecord {
  if (redactKeys.length === 0) return trace;
  const r = <T>(v: T): T => redactValue(v, redactKeys) as T;
  return {
    ...trace,
    ...(trace.fork ? { fork: { ...trace.fork, overrideToolOutput: r(trace.fork.overrideToolOutput) } } : {}),
    toolCalls: trace.toolCalls.map((call) => ({
      ...call,
      input: r(call.input),
      ...(call.output !== undefined ? { output: r(call.output) } : {}),
    })),
    spans: trace.spans.map((span) => (span.meta ? { ...span, meta: r(span.meta) } : span)),
    events: trace.events.map((event) => (event.payload ? { ...event, payload: r(event.payload) } : event)),
  };
}

// ---------------------------------------------------------------------------
// Fork lineage graph
// ---------------------------------------------------------------------------

/** A session in the fork graph. `trace` is absent when a fork's parent isn't stored. */
export interface ForkGraphNode {
  readonly sessionId: string;
  readonly trace?: TraceRecord;
}

/** Parent → fork edge, labeled with where the fork branched. */
export interface ForkGraphEdge {
  readonly branchStepIndex: number;
  readonly createdAt: string;
}

export interface ForkGraph {
  readonly graph: Graph.DirectedGraph<ForkGraphNode, ForkGraphEdge>;
  /** Node index of each session id in `graph`. */
  readonly nodeOf: ReadonlyMap<string, Graph.NodeIndex>;
}

/**
 * Builds the directed fork lineage of `traces`: one node per session and one
 * edge from each fork's parent to the fork. A parent that isn't among `traces`
 * still gets a (trace-less) node, so its forks stay reachable.
 */
export function buildForkGraph(traces: readonly TraceRecord[]): ForkGraph {
  const nodeOf = new Map<string, Graph.NodeIndex>();
  const graph = Graph.directed<ForkGraphNode, ForkGraphEdge>((mutable) => {
    const ensure = (sessionId: string, trace?: TraceRecord) => {
      const existing = nodeOf.get(sessionId);
      if (existing !== undefined) {
        if (trace) Graph.updateNode(mutable, existing, () => ({ sessionId, trace }));
        return existing;
      }
      const index = Graph.addNode(mutable, trace ? { sessionId, trace } : { sessionId });
      nodeOf.set(sessionId, index);
      return index;
    };
    for (const trace of traces) ensure(trace.sessionId, trace);
    for (const trace of traces) {
      if (!trace.fork) continue;
      Graph.addEdge(mutable, ensure(trace.fork.parentSessionId), ensure(trace.sessionId), {
        branchStepIndex: trace.fork.branchStepIndex,
        createdAt: trace.fork.createdAt,
      });
    }
    return undefined;
  });
  return { graph, nodeOf };
}

/** Stored traces forked directly from `sessionId`, oldest first. */
export function forksOf(forkGraph: ForkGraph, sessionId: string): TraceRecord[] {
  const index = forkGraph.nodeOf.get(sessionId);
  if (index === undefined) return [];
  const forks: TraceRecord[] = [];
  for (const child of Graph.successors(forkGraph.graph, index)) {
    const node = Option.getOrUndefined(Graph.getNode(forkGraph.graph, child));
    if (node?.trace) forks.push(node.trace);
  }
  return forks.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** Session ids from the lineage root down to `sessionId` (just `[sessionId]` for a root). */
export function forkLineage(forkGraph: ForkGraph, sessionId: string): string[] {
  const lineage: string[] = [];
  const visited = new Set<Graph.NodeIndex>();
  let index = forkGraph.nodeOf.get(sessionId);
  while (index !== undefined && !visited.has(index)) {
    visited.add(index);
    const node = Option.getOrUndefined(Graph.getNode(forkGraph.graph, index));
    if (node) lineage.unshift(node.sessionId);
    index = Graph.predecessors(forkGraph.graph, index)[0];
  }
  return lineage.length > 0 ? lineage : [sessionId];
}

// ---------------------------------------------------------------------------
// Backends
// ---------------------------------------------------------------------------

export const DEFAULT_DATA_DIR = ".data/time-travel";
export const DEFAULT_BLOB_PREFIX = "eve-time-travel/";
export const DEFAULT_MAX_TRACES = 100;
export const DEFAULT_REDACT_KEYS = ["apiKey", "token", "secret", "password", "authorization"];

/** Raw storage operations each backend implements; the store adds redaction, sorting, and pruning. */
export interface TraceBackendApi {
  readonly mode: TraceStorageMode;
  /** The trace stored under `key`; `None` when absent or unreadable. */
  read(key: string): Effect.Effect<Option.Option<TraceRecord>, TraceStorageError>;
  /** Every readable stored trace. */
  readonly readAll: Effect.Effect<TraceRecord[], TraceStorageError>;
  write(key: string, trace: TraceRecord): Effect.Effect<void, TraceStorageError>;
  /** Keys with their last-write time, for pruning. */
  readonly entries: Effect.Effect<{ key: string; writtenAt: number }[], TraceStorageError>;
  remove(keys: readonly string[]): Effect.Effect<void, TraceStorageError>;
}

export class TraceBackend extends Context.Service<TraceBackend, TraceBackendApi>()(
  "eve-time-travel/TraceBackend",
) {}

/**
 * Reads an env var as an `Option`, treating unset and empty the same.
 *
 * Effect's default `ConfigProvider` snapshots `process.env` on the first lookup in the
 * process and never re-reads it. The store resolves its settings from a fresh snapshot
 * each time a backend is built, so env changes made before building a store (deploy
 * hooks, `vi.stubEnv`) are honored the way plain `process.env` reads were.
 */
const envOption = <A>(config: Config.Config<A>, isEmpty: (a: A) => boolean) =>
  Effect.suspend(() =>
    Config.option(config).pipe(
      Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env: snapshotEnv() })),
    ),
  ).pipe(
    Effect.map(Option.filter((a: A) => !isEmpty(a))),
    Effect.orElseSucceed(() => Option.none<A>()),
  );

function snapshotEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  return env;
}

const blobToken = envOption(Config.Redacted("BLOB_READ_WRITE_TOKEN"), (t) => Redacted.value(t) === "");

/** Decodes stored JSON text; a bad file is logged and skipped rather than failing a whole listing. */
const decodeStored = (text: string, source: string): Effect.Effect<Option.Option<TraceRecord>> =>
  Schema.decodeUnknownEffect(TraceRecordJsonSchema)(text).pipe(
    Effect.map((trace): TraceRecord => trace),
    Effect.mapError((error) => new TraceDecodeError({ source, issue: error.message })),
    Effect.map(Option.some),
    Effect.catchTag("TraceDecodeError", (error) =>
      Console.warn(`[eve-time-travel] skipping unreadable trace ${source}`, error).pipe(Effect.as(Option.none())),
    ),
  );

// --- Local JSON files --------------------------------------------------------

/** An explicit `dataDir` wins; the default yields to `EVE_TIME_TRAVEL_DATA_DIR`. */
const resolveDataDir = (dataDir: string | undefined) =>
  Effect.gen(function* () {
    if (dataDir && dataDir !== DEFAULT_DATA_DIR) return path.resolve(dataDir);
    const fromEnv = yield* envOption(Config.String("EVE_TIME_TRAVEL_DATA_DIR"), (s) => s === "");
    return path.resolve(Option.getOrElse(fromEnv, () => DEFAULT_DATA_DIR));
  });

const fsOp = <A>(operation: LocalFsStorageError["operation"], target: string, run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: (cause) => new LocalFsStorageError({ operation, path: target, cause }) });

/**
 * Local JSON backend: one `<key>.json` file per trace under `<dataDir>/traces`.
 * Writes go to a sibling temp file that is renamed over the target, so readers
 * never see a torn file; `Effect.ensuring` removes the temp file on every exit.
 */
export const makeLocalFsTraceBackend = (dataDir?: string): Effect.Effect<TraceBackendApi> =>
  Effect.gen(function* () {
    const dir = path.join(yield* resolveDataDir(dataDir), "traces");
    const file = (key: string) => path.join(dir, `${key}.json`);

    const keys = fsOp("readdir", dir, async () => {
      try {
        return (await readdir(dir)).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5));
      } catch (error) {
        if (isNotFound(error)) return [];
        throw error;
      }
    });

    const read = (key: string) =>
      fsOp("read", file(key), async () => {
        try {
          return await readFile(file(key), "utf8");
        } catch (error) {
          if (isNotFound(error)) return undefined;
          throw error;
        }
      }).pipe(
        Effect.flatMap((text) => (text === undefined ? Effect.succeed(Option.none()) : decodeStored(text, file(key)))),
      );

    return {
      mode: "local",
      read,
      readAll: keys.pipe(
        Effect.flatMap((all) => Effect.forEach(all, read, { concurrency: 16 })),
        Effect.map((traces) => traces.flatMap(Option.toArray)),
      ),
      write: (key, trace) =>
        Effect.gen(function* () {
          yield* fsOp("mkdir", dir, () => mkdir(dir, { recursive: true }));
          const tmp = `${file(key)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
          yield* fsOp("write", tmp, () => writeFile(tmp, JSON.stringify(trace), "utf8")).pipe(
            Effect.andThen(fsOp("rename", file(key), () => rename(tmp, file(key)))),
            // After a successful rename the temp file is gone and this is a no-op.
            Effect.ensuring(Effect.ignore(fsOp("remove", tmp, () => rm(tmp, { force: true })))),
          );
        }),
      entries: keys.pipe(
        Effect.flatMap((all) =>
          Effect.forEach(
            all,
            (key) =>
              fsOp("stat", file(key), () => stat(file(key))).pipe(
                Effect.map((s) => Option.some({ key, writtenAt: s.mtimeMs })),
                Effect.orElseSucceed(() => Option.none<{ key: string; writtenAt: number }>()),
              ),
            { concurrency: 16 },
          ),
        ),
        Effect.map((found) => found.flatMap(Option.toArray)),
      ),
      remove: (toRemove) =>
        Effect.forEach(toRemove, (key) => fsOp("remove", file(key), () => rm(file(key), { force: true })), {
          concurrency: 16,
          discard: true,
        }),
    } satisfies TraceBackendApi;
  });

export const LocalFsTraceBackendLive = (dataDir?: string) =>
  Layer.effect(TraceBackend, makeLocalFsTraceBackend(dataDir));

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT";
}

// --- Vercel Blob -------------------------------------------------------------

type BlobAccess = "private" | "public";
type BlobSdk = typeof import("@vercel/blob");

/** Two retries with exponential backoff (100 ms, 200 ms) for transient Blob failures. */
const BLOB_RETRY = Schedule.max([Schedule.exponential("100 millis"), Schedule.recurs(2)]);

const isAccessError = (cause: unknown) => /access/i.test(String((cause as Error | undefined)?.message ?? cause));
/** Permanent Blob failures (auth, missing store, bad request) aren't worth retrying. */
const isTransientBlobError = (error: BlobStorageError) =>
  !/access|not found|does not exist|token|suspended|not allowed|too large|pathname/i.test(
    String((error.cause as Error | undefined)?.message ?? error.cause),
  );

/**
 * Vercel Blob backend. The SDK is imported lazily so local-only deployments never
 * load it. `BLOB_READ_WRITE_TOKEN` is read once as a `Redacted` config value and
 * only unwrapped at the SDK boundary. Traces are sensitive, so private blobs are
 * preferred, with a one-time fallback to public access for public-only stores.
 */
export const makeVercelBlobTraceBackend = (blobPrefix: string = DEFAULT_BLOB_PREFIX): Effect.Effect<TraceBackendApi> =>
  Effect.gen(function* () {
    const token = yield* blobToken;
    const preferred = yield* envOption(Config.String("EVE_TIME_TRAVEL_BLOB_ACCESS"), (s) => s === "");
    const prefix = `${blobPrefix.replace(/^\/+/, "")}${blobPrefix && !blobPrefix.endsWith("/") ? "/" : ""}traces/`;
    const pathname = (key: string) => `${prefix}${key}.json`;
    const auth = Option.match(token, { onNone: () => ({}), onSome: (t) => ({ token: Redacted.value(t) }) });
    let access: BlobAccess = Option.getOrUndefined(preferred) === "public" ? "public" : "private";

    const sdk = Effect.promise((): Promise<BlobSdk> => import("@vercel/blob"));

    const call = <A>(
      operation: BlobStorageError["operation"],
      target: string | undefined,
      run: (blob: BlobSdk) => Promise<A>,
    ) =>
      sdk.pipe(
        Effect.flatMap((blob) =>
          Effect.tryPromise({
            try: () => run(blob),
            catch: (cause) => new BlobStorageError({ operation, ...(target ? { pathname: target } : {}), cause }),
          }),
        ),
        Effect.retry({ schedule: BLOB_RETRY, while: isTransientBlobError }),
        Effect.withSpan(`time-travel.blob.${operation}`, { attributes: { pathname: target ?? prefix, access } }),
      );

    /** Runs with the current access mode; on an access error, retries once with the other and keeps it. */
    const withAccess = <A>(
      operation: BlobStorageError["operation"],
      target: string,
      run: (blob: BlobSdk, a: BlobAccess) => Promise<A>,
    ) =>
      call(operation, target, (blob) => run(blob, access)).pipe(
        Effect.catchIf(
          (error) => isAccessError(error.cause),
          () => {
            const other: BlobAccess = access === "private" ? "public" : "private";
            return call(operation, target, (blob) => run(blob, other)).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  access = other;
                }),
              ),
            );
          },
        ),
      );

    const listAll = call("list", undefined, async (blob) => {
      const blobs: { pathname: string; uploadedAt: Date }[] = [];
      let cursor: string | undefined;
      do {
        const page = await blob.list({ prefix, cursor, limit: 1000, ...auth });
        blobs.push(...page.blobs);
        cursor = page.hasMore ? page.cursor : undefined;
      } while (cursor);
      return blobs;
    });

    const readPath = (blobPathname: string) =>
      withAccess("get", blobPathname, async (blob, a) => {
        const result = await blob.get(blobPathname, { access: a, useCache: false, ...auth });
        if (!result || result.statusCode !== 200) return undefined;
        return new Response(result.stream).text();
      }).pipe(
        Effect.flatMap((text) => (text === undefined ? Effect.succeed(Option.none()) : decodeStored(text, blobPathname))),
      );

    return {
      mode: "vercel-blob",
      read: (key) =>
        call("head", pathname(key), async (blob) => {
          try {
            await blob.head(pathname(key), auth);
            return true;
          } catch (error) {
            if (error instanceof blob.BlobNotFoundError) return false;
            throw error;
          }
        }).pipe(Effect.flatMap((exists) => (exists ? readPath(pathname(key)) : Effect.succeed(Option.none())))),
      readAll: listAll.pipe(
        Effect.flatMap((blobs) => Effect.forEach(blobs, (b) => readPath(b.pathname), { concurrency: 8 })),
        Effect.map((traces) => traces.flatMap(Option.toArray)),
      ),
      write: (key, trace) =>
        withAccess("put", pathname(key), (blob, a) =>
          blob.put(pathname(key), JSON.stringify(trace), {
            access: a,
            addRandomSuffix: false,
            allowOverwrite: true,
            contentType: "application/json",
            ...auth,
          }),
        ).pipe(Effect.asVoid),
      entries: listAll.pipe(
        Effect.map((blobs) =>
          blobs.map((b) => ({ key: b.pathname.slice(prefix.length, -".json".length), writtenAt: b.uploadedAt.getTime() })),
        ),
      ),
      remove: (keys) =>
        keys.length === 0 ? Effect.void : call("del", undefined, (blob) => blob.del(keys.map(pathname), auth)),
    } satisfies TraceBackendApi;
  });

export const VercelBlobTraceBackendLive = (blobPrefix?: string) =>
  Layer.effect(TraceBackend, makeVercelBlobTraceBackend(blobPrefix));

// ---------------------------------------------------------------------------
// Trace store service
// ---------------------------------------------------------------------------

export interface TraceStoreOptions {
  readonly storage?: "auto" | "blob" | "fs";
  readonly blobPrefix?: string;
  readonly dataDir?: string;
  readonly maxTraces?: number;
  readonly redactKeys?: readonly string[];
}

/** The Effect-native trace store. Every operation is traced as a `time-travel.store.*` span. */
export interface TraceStoreApi {
  readonly backend: TraceStorageMode;
  /** Every stored trace, most recently updated first. */
  readonly listTraces: Effect.Effect<TraceRecord[], TraceStorageError>;
  /** The trace for `sessionId`, if stored. */
  findTrace(sessionId: string): Effect.Effect<Option.Option<TraceRecord>, TraceStorageError>;
  /** The trace for `sessionId`, failing with a typed error when it isn't stored. */
  getTrace(
    sessionId: string,
  ): Effect.Effect<TraceRecord, TraceNotFoundError | InvalidSessionIdError | TraceStorageError>;
  /** Redacts and persists `trace`, then prunes the oldest non-sample traces beyond `maxTraces`. */
  saveTrace(trace: TraceRecord): Effect.Effect<TraceRecord, TraceStorageError>;
  /** Traces forked from `parentSessionId`, oldest first. */
  listForks(parentSessionId: string): Effect.Effect<TraceRecord[], TraceStorageError>;
  /** The fork lineage of every stored trace. */
  readonly forkGraph: Effect.Effect<ForkGraph, TraceStorageError>;
  /** Persists {@link SAMPLE_TRACES} when the store holds nothing, then lists every trace. */
  readonly seedIfEmpty: Effect.Effect<TraceRecord[], TraceStorageError>;
}

export class TraceStoreService extends Context.Service<TraceStoreService, TraceStoreApi>()(
  "eve-time-travel/TraceStoreService",
) {}

/** `blob` when forced, or under `auto` when `BLOB_READ_WRITE_TOKEN` is set; `fs` otherwise. */
export const resolveStorageBackend = (options: TraceStoreOptions): Effect.Effect<"blob" | "fs"> => {
  const storage = options.storage ?? "auto";
  if (storage !== "auto") return Effect.succeed(storage);
  return blobToken.pipe(Effect.map((token) => (Option.isSome(token) ? "blob" : "fs")));
};

/** The backend layer `options` select. */
export const TraceBackendLayer = (options: TraceStoreOptions = {}): Layer.Layer<TraceBackend> =>
  Layer.effect(
    TraceBackend,
    Effect.flatMap(resolveStorageBackend(options), (choice) =>
      choice === "blob" ? makeVercelBlobTraceBackend(options.blobPrefix) : makeLocalFsTraceBackend(options.dataDir),
    ),
  );

const SAMPLE_KEYS = new Set(SAMPLE_TRACES.map((t) => traceKey(t.sessionId)));

/** Builds the store on top of whichever `TraceBackend` is in context. */
export const makeTraceStore = (options: TraceStoreOptions = {}): Effect.Effect<TraceStoreApi, never, TraceBackend> =>
  Effect.gen(function* () {
    const backend = yield* TraceBackend;
    const maxTraces = options.maxTraces ?? DEFAULT_MAX_TRACES;
    const redactKeys = options.redactKeys ?? DEFAULT_REDACT_KEYS;

    const prune = Effect.gen(function* () {
      const prunable = (yield* backend.entries).filter((e) => !SAMPLE_KEYS.has(e.key));
      if (prunable.length <= maxTraces) return;
      prunable.sort((a, b) => b.writtenAt - a.writtenAt);
      yield* backend.remove(prunable.slice(maxTraces).map((e) => e.key));
    });

    const listTraces = backend.readAll.pipe(
      Effect.map((traces) => traces.sort(byUpdatedDesc)),
      Effect.withSpan("time-travel.store.listTraces"),
    );
    const forkGraph = backend.readAll.pipe(Effect.map(buildForkGraph), Effect.withSpan("time-travel.store.forkGraph"));

    const findTrace = (sessionId: string) =>
      (sessionId === "" ? Effect.succeed(Option.none<TraceRecord>()) : backend.read(traceKey(sessionId))).pipe(
        Effect.withSpan("time-travel.store.findTrace", { attributes: { sessionId } }),
      );

    return {
      backend: backend.mode,
      listTraces,
      findTrace,
      getTrace: (sessionId) =>
        sessionId.trim() === ""
          ? Effect.fail(new InvalidSessionIdError({ sessionId, reason: "a session id is required" }))
          : findTrace(sessionId).pipe(
              Effect.flatMap(
                Option.match({
                  onNone: () => Effect.fail(new TraceNotFoundError({ sessionId })),
                  onSome: Effect.succeed,
                }),
              ),
            ),
      saveTrace: (trace) =>
        Effect.gen(function* () {
          const redacted = redactTrace(trace, redactKeys);
          yield* backend.write(traceKey(trace.sessionId), redacted);
          // Pruning is housekeeping: a failure is logged and never fails the save.
          yield* prune.pipe(
            Effect.catchCause((cause) => Console.warn("[eve-time-travel] pruning traces failed", Cause.squash(cause))),
          );
          return redacted;
        }).pipe(Effect.withSpan("time-travel.store.saveTrace", { attributes: { sessionId: trace.sessionId } })),
      listForks: (parentSessionId) =>
        forkGraph.pipe(
          Effect.map((graph) => forksOf(graph, parentSessionId)),
          Effect.withSpan("time-travel.store.listForks", { attributes: { parentSessionId } }),
        ),
      forkGraph,
      seedIfEmpty: Effect.gen(function* () {
        const existing = yield* backend.entries;
        if (existing.length === 0) {
          yield* Effect.forEach(SAMPLE_TRACES, (sample) => backend.write(traceKey(sample.sessionId), sample), {
            discard: true,
          });
        }
        return yield* listTraces;
      }).pipe(Effect.withSpan("time-travel.store.seedIfEmpty")),
    } satisfies TraceStoreApi;
  });

/** `TraceStoreService` over the backend `options` select. */
export const TraceStoreLayer = (options: TraceStoreOptions = {}): Layer.Layer<TraceStoreService> =>
  Layer.effect(TraceStoreService, makeTraceStore(options)).pipe(Layer.provide(TraceBackendLayer(options)));

// ---------------------------------------------------------------------------
// Promise facade
// ---------------------------------------------------------------------------

/** Promise API over {@link TraceStoreService}, for callers outside Effect. */
export interface TraceStore {
  backend(): TraceStorageMode;
  /** Every stored trace, most recently updated first. */
  listTraces(): Promise<TraceRecord[]>;
  getTrace(sessionId: string): Promise<TraceRecord | null>;
  /** Redacts and persists `trace`, then prunes the oldest non-sample traces beyond `maxTraces`. */
  saveTrace(trace: TraceRecord): Promise<TraceRecord>;
  /** Traces forked from `parentSessionId`, oldest first. */
  listForks(parentSessionId: string): Promise<TraceRecord[]>;
  /** Persists {@link SAMPLE_TRACES} when the store holds nothing, then lists every trace. */
  seedIfEmpty(): Promise<TraceRecord[]>;
}

/**
 * A promise-returning trace store backed by its own `ManagedRuntime`. The
 * backend is chosen once, here, so `backend()` answers synchronously and every
 * later call uses the same storage.
 */
export function createTraceStore(options: TraceStoreOptions = {}): TraceStore {
  const choice = Effect.runSync(resolveStorageBackend(options));
  const runtime = ManagedRuntime.make(TraceStoreLayer({ ...options, storage: choice }));
  const run = <A, E>(f: (store: TraceStoreApi) => Effect.Effect<A, E>) =>
    runtime.runPromise(TraceStoreService.use(f));
  const mode: TraceStorageMode = choice === "blob" ? "vercel-blob" : "local";

  return {
    backend: () => mode,
    listTraces: () => run((s) => s.listTraces),
    getTrace: (sessionId) => run((s) => s.findTrace(sessionId).pipe(Effect.map(Option.getOrNull))),
    saveTrace: (trace) => run((s) => s.saveTrace(trace)),
    listForks: (parentSessionId) => run((s) => s.listForks(parentSessionId)),
    seedIfEmpty: () => run((s) => s.seedIfEmpty),
  };
}

/** A filesystem- and URL-safe key for a session id; unsafe ids get a hash suffix to stay unique. */
export function traceKey(sessionId: string): string {
  if (/^[A-Za-z0-9._-]{1,120}$/.test(sessionId) && !sessionId.startsWith(".")) return sessionId;
  const safe = sessionId.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "_").slice(0, 100);
  return `${safe}-${createHash("sha256").update(sessionId).digest("hex").slice(0, 12)}`;
}

function byUpdatedDesc(a: TraceRecord, b: TraceRecord): number {
  return b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt);
}
