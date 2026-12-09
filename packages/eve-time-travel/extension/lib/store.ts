import { createHash, randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { TraceRecord, TraceStorageMode } from "./contracts.js";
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
 */
export function redactValue(value: unknown, redactKeys: readonly string[]): unknown {
  const keys = redactKeys.map(normalizeKey).filter(Boolean);
  if (keys.length === 0) return value;
  const isSensitive = (key: string) => {
    const k = normalizeKey(key);
    return keys.some((r) => k === r || k.endsWith(r));
  };
  const seen = new WeakSet<object>();
  const walk = (v: unknown, depth: number): unknown => {
    if (v === null || typeof v !== "object") return v;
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
// Store
// ---------------------------------------------------------------------------

export interface TraceStoreOptions {
  readonly storage?: "auto" | "blob" | "fs";
  readonly blobPrefix?: string;
  readonly dataDir?: string;
  readonly maxTraces?: number;
  readonly redactKeys?: string[];
}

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

export const DEFAULT_DATA_DIR = ".data/time-travel";
export const DEFAULT_BLOB_PREFIX = "eve-time-travel/";
export const DEFAULT_MAX_TRACES = 100;
export const DEFAULT_REDACT_KEYS = ["apiKey", "token", "secret", "password", "authorization"];

/** Raw storage operations each backend implements; the store adds redaction, sorting, and pruning. */
interface Backend {
  readonly mode: TraceStorageMode;
  read(key: string): Promise<TraceRecord | null>;
  readAll(): Promise<TraceRecord[]>;
  write(key: string, trace: TraceRecord): Promise<void>;
  /** Keys with their last-write time, for pruning. */
  entries(): Promise<{ key: string; writtenAt: number }[]>;
  remove(keys: string[]): Promise<void>;
}

export function createTraceStore(options: TraceStoreOptions = {}): TraceStore {
  const storage = options.storage ?? "auto";
  const useBlob = storage === "blob" || (storage === "auto" && Boolean(process.env.BLOB_READ_WRITE_TOKEN));
  const maxTraces = options.maxTraces ?? DEFAULT_MAX_TRACES;
  const redactKeys = options.redactKeys ?? DEFAULT_REDACT_KEYS;
  const backend: Backend = useBlob
    ? blobBackend(options.blobPrefix ?? DEFAULT_BLOB_PREFIX)
    : fsBackend(resolveDataDir(options.dataDir));

  const listTraces = async () => (await backend.readAll()).sort(byUpdatedDesc);

  return {
    backend: () => backend.mode,
    listTraces,
    async getTrace(sessionId) {
      return backend.read(traceKey(sessionId));
    },
    async saveTrace(trace) {
      const redacted = redactTrace(trace, redactKeys);
      await backend.write(traceKey(trace.sessionId), redacted);
      await prune(backend, maxTraces).catch((error: unknown) => {
        console.warn("[eve-time-travel] pruning traces failed", error);
      });
      return redacted;
    },
    async listForks(parentSessionId) {
      return (await backend.readAll())
        .filter((trace) => trace.fork?.parentSessionId === parentSessionId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    },
    async seedIfEmpty() {
      const existing = await backend.entries();
      if (existing.length === 0) {
        for (const sample of SAMPLE_TRACES) await backend.write(traceKey(sample.sessionId), sample);
      }
      return listTraces();
    },
  };
}

/** An explicit `dataDir` wins; the default yields to `EVE_TIME_TRAVEL_DATA_DIR`. */
function resolveDataDir(dataDir: string | undefined): string {
  if (dataDir && dataDir !== DEFAULT_DATA_DIR) return path.resolve(dataDir);
  return path.resolve(process.env.EVE_TIME_TRAVEL_DATA_DIR || DEFAULT_DATA_DIR);
}

const SAMPLE_KEYS = new Set(SAMPLE_TRACES.map((t) => traceKey(t.sessionId)));

async function prune(backend: Backend, maxTraces: number): Promise<void> {
  const prunable = (await backend.entries()).filter((e) => !SAMPLE_KEYS.has(e.key));
  if (prunable.length <= maxTraces) return;
  prunable.sort((a, b) => b.writtenAt - a.writtenAt);
  await backend.remove(prunable.slice(maxTraces).map((e) => e.key));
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

function parseTrace(text: string, source: string): TraceRecord | null {
  try {
    const value = JSON.parse(text) as TraceRecord;
    return value && typeof value.sessionId === "string" ? value : null;
  } catch (error) {
    console.warn(`[eve-time-travel] skipping unreadable trace ${source}`, error);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Local JSON backend
// ---------------------------------------------------------------------------

function fsBackend(dataDir: string): Backend {
  const dir = path.join(dataDir, "traces");
  const file = (key: string) => path.join(dir, `${key}.json`);
  const keys = async () => {
    try {
      return (await readdir(dir)).filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -5));
    } catch (error) {
      if (isNotFound(error)) return [];
      throw error;
    }
  };
  const read = async (key: string) => {
    try {
      return parseTrace(await readFile(file(key), "utf8"), file(key));
    } catch (error) {
      if (isNotFound(error)) return null;
      throw error;
    }
  };

  return {
    mode: "local",
    read,
    async readAll() {
      const traces = await Promise.all((await keys()).map(read));
      return traces.filter((t): t is TraceRecord => t !== null);
    },
    async write(key, trace) {
      await mkdir(dir, { recursive: true });
      // Write to a sibling temp file and rename over the target: readers never see a torn file.
      const tmp = `${file(key)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
      try {
        await writeFile(tmp, JSON.stringify(trace), "utf8");
        await rename(tmp, file(key));
      } catch (error) {
        await rm(tmp, { force: true });
        throw error;
      }
    },
    async entries() {
      const result = await Promise.all(
        (await keys()).map(async (key) => {
          try {
            return { key, writtenAt: (await stat(file(key))).mtimeMs };
          } catch {
            return null;
          }
        }),
      );
      return result.filter((e): e is { key: string; writtenAt: number } => e !== null);
    },
    async remove(toRemove) {
      await Promise.all(toRemove.map((key) => rm(file(key), { force: true })));
    },
  };
}

function isNotFound(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ENOENT";
}

// ---------------------------------------------------------------------------
// Vercel Blob backend
// ---------------------------------------------------------------------------

type BlobAccess = "private" | "public";

function blobBackend(blobPrefix: string): Backend {
  const prefix = `${blobPrefix.replace(/^\/+/, "")}${blobPrefix && !blobPrefix.endsWith("/") ? "/" : ""}traces/`;
  const pathname = (key: string) => `${prefix}${key}.json`;
  // Traces are sensitive, so prefer private blobs; fall back once if the store is public-only.
  let access: BlobAccess = process.env.EVE_TIME_TRAVEL_BLOB_ACCESS === "public" ? "public" : "private";
  const withAccess = async <T>(fn: (a: BlobAccess) => Promise<T>): Promise<T> => {
    try {
      return await fn(access);
    } catch (error) {
      if (!/access/i.test(String((error as Error)?.message ?? error))) throw error;
      const other: BlobAccess = access === "private" ? "public" : "private";
      const result = await fn(other);
      access = other;
      return result;
    }
  };

  const listAll = async () => {
    const { list } = await import("@vercel/blob");
    const blobs: { pathname: string; uploadedAt: Date }[] = [];
    let cursor: string | undefined;
    do {
      const page = await list({ prefix, cursor, limit: 1000 });
      blobs.push(...page.blobs);
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return blobs;
  };

  const readPath = async (blobPathname: string): Promise<TraceRecord | null> => {
    const { get } = await import("@vercel/blob");
    const result = await withAccess((a) => get(blobPathname, { access: a, useCache: false }));
    if (!result || result.statusCode !== 200) return null;
    return parseTrace(await new Response(result.stream).text(), blobPathname);
  };

  return {
    mode: "vercel-blob",
    async read(key) {
      const { head, BlobNotFoundError } = await import("@vercel/blob");
      try {
        await head(pathname(key));
      } catch (error) {
        if (error instanceof BlobNotFoundError) return null;
        throw error;
      }
      return readPath(pathname(key));
    },
    async readAll() {
      const blobs = await listAll();
      const traces = await mapLimit(blobs, 8, (blob) => readPath(blob.pathname));
      return traces.filter((t): t is TraceRecord => t !== null);
    },
    async write(key, trace) {
      const { put } = await import("@vercel/blob");
      await withAccess((a) =>
        put(pathname(key), JSON.stringify(trace), {
          access: a,
          addRandomSuffix: false,
          allowOverwrite: true,
          contentType: "application/json",
        }),
      );
    },
    async entries() {
      return (await listAll()).map((blob) => ({
        key: blob.pathname.slice(prefix.length, -".json".length),
        writtenAt: blob.uploadedAt.getTime(),
      }));
    },
    async remove(keys) {
      if (keys.length === 0) return;
      const { del } = await import("@vercel/blob");
      await del(keys.map(pathname));
    },
  };
}

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
