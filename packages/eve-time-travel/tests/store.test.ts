import { readdir, readFile, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "@effect/vitest";
import { Effect, Graph, Layer, Option, Redacted } from "effect";
import { TestConsole } from "effect/testing";
import type { TraceRecord } from "../extension/lib/contracts";
import {
  LocalFsTraceBackendLive,
  SAMPLE_TRACES,
  TraceStoreLayer,
  TraceStoreService,
  buildForkGraph,
  createTraceStore,
  forkLineage,
  forksOf,
  makeTraceStore,
  redactValue,
  type TraceStoreApi,
  type TraceStoreOptions,
} from "../extension/lib/store";
import { makeTrace, tempDirScoped } from "./fixtures";

beforeEach(() => {
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", "");
  vi.stubEnv("EVE_TIME_TRAVEL_DATA_DIR", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** Builds a `TraceStoreService` over the local fs backend in `dir` and hands back its API. */
const storeIn = (dir: string, options: TraceStoreOptions = {}): Effect.Effect<TraceStoreApi> =>
  TraceStoreService.use(Effect.succeed).pipe(Effect.provide(TraceStoreLayer({ storage: "fs", dataDir: dir, ...options })));

/** A scoped temp dir plus a store over it; the dir is removed when the test's scope closes. */
const setup = (options: TraceStoreOptions = {}) =>
  Effect.gen(function* () {
    const dir = yield* tempDirScoped();
    const store = yield* storeIn(dir, options);
    return { dir, store, tracesDir: path.join(dir, "traces") };
  });

const fs = <A>(run: () => Promise<A>) => Effect.promise(run);

describe("TraceStoreService (local fs backend)", () => {
  it.effect("reports the local backend", () =>
    Effect.gen(function* () {
      const { store } = yield* setup();
      expect(store.backend).toBe("local");
    }),
  );

  it.effect("uses the local backend under storage: auto when no Blob token is set", () =>
    Effect.gen(function* () {
      const { dir } = yield* setup();
      const auto = yield* storeIn(dir, { storage: "auto" });
      expect(auto.backend).toBe("local");
    }),
  );

  it.effect("returns an empty list and nothing for unknown ids before anything is saved", () =>
    Effect.gen(function* () {
      const { store } = yield* setup();
      expect(yield* store.listTraces).toEqual([]);
      expect(Option.isNone(yield* store.findTrace("missing"))).toBe(true);
      expect(yield* store.listForks("missing")).toEqual([]);
    }),
  );

  it.effect("round-trips a saved trace through disk", () =>
    Effect.gen(function* () {
      const { dir, store } = yield* setup();
      const trace = makeTrace({
        calls: [{ name: "fetch_service_telemetry", input: { service: "checkout-api" }, output: { p95Ms: 412 } }],
      });
      yield* store.saveTrace(trace);

      expect(yield* store.getTrace(trace.sessionId)).toEqual(trace);

      // A brand-new store over the same directory sees the same data: it really is durable.
      const reopened = yield* storeIn(dir);
      expect(yield* reopened.getTrace(trace.sessionId)).toEqual(trace);
    }),
  );

  it.effect("writes one JSON file per trace and leaves no temp files behind", () =>
    Effect.gen(function* () {
      const { store, tracesDir } = yield* setup();
      yield* store.saveTrace(makeTrace());
      yield* store.saveTrace(makeTrace());
      const files = yield* fs(() => readdir(tracesDir));
      expect(files).toHaveLength(2);
      expect(files.every((name) => name.endsWith(".json"))).toBe(true);
    }),
  );

  it.effect("overwrites a trace saved again under the same session id", () =>
    Effect.gen(function* () {
      const { store } = yield* setup();
      const trace = makeTrace({ status: "running" });
      yield* store.saveTrace(trace);
      yield* store.saveTrace({ ...trace, status: "completed", updatedAt: "2027-01-01T00:00:00.000Z" });

      const all = yield* store.listTraces;
      expect(all).toHaveLength(1);
      expect(all[0]?.status).toBe("completed");
    }),
  );

  it.effect("lists traces most recently updated first", () =>
    Effect.gen(function* () {
      const { store } = yield* setup();
      const older = makeTrace({ updatedAt: "2026-12-01T00:00:00.000Z" });
      const newest = makeTrace({ updatedAt: "2026-12-03T00:00:00.000Z" });
      const middle = makeTrace({ updatedAt: "2026-12-02T00:00:00.000Z" });
      for (const trace of [older, newest, middle]) yield* store.saveTrace(trace);

      const ids = (yield* store.listTraces).map((t) => t.sessionId);
      expect(ids).toEqual([newest.sessionId, middle.sessionId, older.sessionId]);
    }),
  );

  it.effect("stores session ids with path separators safely inside the data dir", () =>
    Effect.gen(function* () {
      const { dir, store, tracesDir } = yield* setup();
      const hostile = makeTrace({ sessionId: "../../escape/../me" });
      yield* store.saveTrace(hostile);

      expect(yield* store.getTrace("../../escape/../me")).toMatchObject({ sessionId: "../../escape/../me" });
      const files = yield* fs(() => readdir(tracesDir));
      expect(files).toHaveLength(1);
      expect(files[0]).not.toContain("/");
      // Nothing was written outside the temp directory's traces folder.
      expect(yield* fs(() => readdir(dir))).toEqual(["traces"]);
    }),
  );

  it.effect("keeps distinct unsafe ids distinct", () =>
    Effect.gen(function* () {
      const { store } = yield* setup();
      yield* store.saveTrace(makeTrace({ sessionId: "a/b" }));
      yield* store.saveTrace(makeTrace({ sessionId: "a:b" }));
      expect((yield* store.listTraces).map((t) => t.sessionId).sort()).toEqual(["a/b", "a:b"]);
    }),
  );

  it.effect("skips unreadable trace files instead of failing the whole list", () =>
    Effect.gen(function* () {
      const { store, tracesDir } = yield* setup();
      const good = makeTrace();
      yield* store.saveTrace(good);
      yield* fs(() => writeFile(path.join(tracesDir, "corrupt.json"), "{ not json", "utf8"));
      // Well-formed JSON with the wrong shape is rejected by the TraceRecord schema too.
      yield* fs(() => writeFile(path.join(tracesDir, "wrong-shape.json"), JSON.stringify({ sessionId: 7 }), "utf8"));

      const all = yield* store.listTraces;
      expect(all.map((t) => t.sessionId)).toEqual([good.sessionId]);
      // Each skipped file is reported through the Effect Console (captured by TestConsole here).
      const warnings = (yield* TestConsole.warnLines).filter((line): line is string => typeof line === "string");
      expect(warnings.filter((line) => line.startsWith("[eve-time-travel] skipping unreadable trace"))).toHaveLength(2);
      expect(warnings.some((line) => line.endsWith("corrupt.json"))).toBe(true);
      expect(warnings.some((line) => line.endsWith("wrong-shape.json"))).toBe(true);
    }),
  );

  it.effect("falls back to EVE_TIME_TRAVEL_DATA_DIR when no dataDir is passed", () =>
    Effect.gen(function* () {
      const { dir, store } = yield* setup();
      vi.stubEnv("EVE_TIME_TRAVEL_DATA_DIR", dir);
      const envStore = yield* TraceStoreService.use(Effect.succeed).pipe(
        Effect.provide(TraceStoreLayer({ storage: "fs" })),
      );
      const trace = makeTrace();
      yield* envStore.saveTrace(trace);
      expect(yield* store.getTrace(trace.sessionId)).toEqual(trace);
    }),
  );
});

describe("typed errors", () => {
  it.effect("getTrace fails with TraceNotFoundError, recoverable with Effect.catchTag", () =>
    Effect.gen(function* () {
      const { store } = yield* setup();
      const error = yield* Effect.flip(store.getTrace("missing"));
      expect(error._tag).toBe("TraceNotFoundError");
      expect(error.message).toBe('No trace for session "missing".');

      const recovered = yield* store.getTrace("missing").pipe(
        Effect.catchTag("TraceNotFoundError", (e) => Effect.succeed(`fallback for ${e.sessionId}`)),
      );
      expect(recovered).toBe("fallback for missing");
    }),
  );

  it.effect("getTrace rejects a blank session id with InvalidSessionIdError", () =>
    Effect.gen(function* () {
      const { store } = yield* setup();
      const error = yield* Effect.flip(store.getTrace("  "));
      expect(error._tag).toBe("InvalidSessionIdError");
      expect(yield* store.findTrace("")).toEqual(Option.none());
    }),
  );

  it.effect("a storage failure surfaces as LocalFsStorageError", () =>
    Effect.gen(function* () {
      const dir = yield* tempDirScoped();
      // A regular file where the data directory should be makes mkdir fail.
      const blocked = path.join(dir, "not-a-dir");
      yield* fs(() => writeFile(blocked, "x", "utf8"));
      const store = yield* storeIn(blocked);

      const operation = yield* store.saveTrace(makeTrace()).pipe(
        Effect.as("saved"),
        Effect.catchTag("LocalFsStorageError", (e) => Effect.succeed(e.operation)),
      );
      expect(operation).toBe("mkdir");
    }),
  );
});

describe("TraceStoreService layers", () => {
  it.effect("composes makeTraceStore with an explicit LocalFsTraceBackendLive layer", () =>
    Effect.gen(function* () {
      const dir = yield* tempDirScoped();
      const StoreLive = Layer.effect(TraceStoreService, makeTraceStore({ maxTraces: 5 })).pipe(
        Layer.provide(LocalFsTraceBackendLive(dir)),
      );
      const trace = makeTrace();
      const loaded = yield* Effect.gen(function* () {
        const store = yield* TraceStoreService;
        yield* store.saveTrace(trace);
        return yield* store.getTrace(trace.sessionId);
      }).pipe(Effect.provide(StoreLive));
      expect(loaded).toEqual(trace);
      expect(yield* fs(() => readdir(path.join(dir, "traces")))).toEqual([`${trace.sessionId}.json`]);
    }),
  );

  it.effect("builds the fork graph of the stored traces", () =>
    Effect.gen(function* () {
      const { store } = yield* setup();
      yield* store.seedIfEmpty;
      const forkGraph = yield* store.forkGraph;
      expect(Graph.nodeCount(forkGraph.graph)).toBe(SAMPLE_TRACES.length);
      expect(Graph.edgeCount(forkGraph.graph)).toBe(1);
    }),
  );
});

describe("redaction on save", () => {
  const secretTrace = () =>
    makeTrace({
      calls: [
        {
          name: "call_partner_api",
          input: { url: "https://partner.example", apiKey: "sk-live-123", headers: { Authorization: "Bearer abc" } },
          output: { ok: true, session: { accessToken: "tok-999", user: "ada" } },
        },
      ],
      events: [
        { line: 1, type: "tool.called", timestamp: "2026-12-01T00:00:00.000Z", summary: "called", payload: { password: "hunter2", n: 1 } },
      ],
    });

  it.effect("redacts sensitive keys in inputs, outputs, and event payloads before persisting", () =>
    Effect.gen(function* () {
      const { store, tracesDir } = yield* setup();
      const trace = secretTrace();
      const saved = yield* store.saveTrace(trace);

      const call = saved.toolCalls[0]!;
      expect(call.input).toEqual({
        url: "https://partner.example",
        apiKey: "[REDACTED]",
        headers: { Authorization: "[REDACTED]" },
      });
      expect(call.output).toEqual({ ok: true, session: { accessToken: "[REDACTED]", user: "ada" } });
      expect(saved.events[0]?.payload).toEqual({ password: "[REDACTED]", n: 1 });

      const raw = yield* fs(() => readFile(path.join(tracesDir, `${trace.sessionId}.json`), "utf8"));
      expect(raw).not.toContain("sk-live-123");
      expect(raw).not.toContain("tok-999");
      expect(raw).not.toContain("hunter2");
      expect(yield* store.getTrace(trace.sessionId)).toEqual(saved);
    }),
  );

  it.effect("does not mutate the caller's trace", () =>
    Effect.gen(function* () {
      const { store } = yield* setup();
      const trace = secretTrace();
      const before = structuredClone(trace);
      yield* store.saveTrace(trace);
      expect(trace).toEqual(before);
    }),
  );

  it.effect("honors custom redactKeys, including an empty list", () =>
    Effect.gen(function* () {
      const { dir } = yield* setup();
      const plain = yield* storeIn(dir, { redactKeys: [] });
      const saved = yield* plain.saveTrace(secretTrace());
      expect(saved.toolCalls[0]?.input).toMatchObject({ apiKey: "sk-live-123" });

      const custom = yield* storeIn(dir, { redactKeys: ["user"] });
      const saved2 = yield* custom.saveTrace(makeTrace({ calls: [{ name: "t", output: { user: "ada", apiKey: "keep" } }] }));
      expect(saved2.toolCalls[0]?.output).toEqual({ user: "[REDACTED]", apiKey: "keep" });
    }),
  );

  it.effect("redacts a fork's override output", () =>
    Effect.gen(function* () {
      const { store } = yield* setup();
      const parent = makeTrace();
      const fork = makeTrace({
        fork: {
          parentSessionId: parent.sessionId,
          branchStepIndex: 0,
          overrideToolOutput: { secret: "shh", visible: 1 },
          createdAt: "2026-12-01T00:00:00.000Z",
        },
      });
      const saved = yield* store.saveTrace(fork);
      expect(saved.fork?.overrideToolOutput).toEqual({ secret: "[REDACTED]", visible: 1 });
    }),
  );

  it.effect("redacts Effect Redacted values under any key", () =>
    Effect.gen(function* () {
      const { store, tracesDir } = yield* setup();
      const trace = makeTrace({
        calls: [{ name: "connect", input: { dsn: Redacted.make("postgres://u:pw@db/prod"), region: "iad1" } }],
      });
      const saved = yield* store.saveTrace(trace);
      expect(saved.toolCalls[0]?.input).toEqual({ dsn: "[REDACTED]", region: "iad1" });
      const raw = yield* fs(() => readFile(path.join(tracesDir, `${trace.sessionId}.json`), "utf8"));
      expect(raw).not.toContain("pw@db");
    }),
  );
});

describe("listForks", () => {
  it.effect("returns only direct forks of the parent, oldest first", () =>
    Effect.gen(function* () {
      const { store } = yield* setup();
      const parent = makeTrace();
      const other = makeTrace();
      const lineage = (parentSessionId: string, createdAt: string) => ({
        parentSessionId,
        branchStepIndex: 1,
        createdAt,
      });
      const late = makeTrace({ createdAt: "2026-12-05T00:00:00.000Z", fork: lineage(parent.sessionId, "2026-12-05T00:00:00.000Z") });
      const early = makeTrace({ createdAt: "2026-12-02T00:00:00.000Z", fork: lineage(parent.sessionId, "2026-12-02T00:00:00.000Z") });
      const unrelated = makeTrace({ fork: lineage(other.sessionId, "2026-12-03T00:00:00.000Z") });
      for (const trace of [parent, other, late, early, unrelated]) yield* store.saveTrace(trace);

      const forks = yield* store.listForks(parent.sessionId);
      expect(forks.map((t) => t.sessionId)).toEqual([early.sessionId, late.sessionId]);
    }),
  );

  it.effect("still finds forks whose parent trace was never stored", () =>
    Effect.gen(function* () {
      const { store } = yield* setup();
      const orphan = makeTrace({
        fork: { parentSessionId: "pruned-parent", branchStepIndex: 0, createdAt: "2026-12-02T00:00:00.000Z" },
      });
      yield* store.saveTrace(orphan);
      expect((yield* store.listForks("pruned-parent")).map((t) => t.sessionId)).toEqual([orphan.sessionId]);
    }),
  );
});

describe("seedIfEmpty", () => {
  it.effect("seeds the sample traces into an empty store and returns them", () =>
    Effect.gen(function* () {
      const { store } = yield* setup();
      const seeded = yield* store.seedIfEmpty;
      expect(seeded.map((t) => t.sessionId).sort()).toEqual(SAMPLE_TRACES.map((t) => t.sessionId).sort());
      expect(seeded.every((t) => t.isSample)).toBe(true);
    }),
  );

  it.effect("is idempotent", () =>
    Effect.gen(function* () {
      const { store } = yield* setup();
      yield* store.seedIfEmpty;
      const again = yield* store.seedIfEmpty;
      expect(again).toHaveLength(SAMPLE_TRACES.length);
    }),
  );

  it.effect("does not seed a store that already holds traces", () =>
    Effect.gen(function* () {
      const { store } = yield* setup();
      const mine = makeTrace();
      yield* store.saveTrace(mine);
      const listed = yield* store.seedIfEmpty;
      expect(listed.map((t) => t.sessionId)).toEqual([mine.sessionId]);
    }),
  );
});

describe("pruning (maxTraces)", () => {
  /** Saves traces with strictly increasing file mtimes so pruning order is deterministic. */
  const saveAged = (target: TraceStoreApi, tracesDir: string, traces: readonly TraceRecord[]) =>
    Effect.gen(function* () {
      const base = Date.now() / 1000 - 1000;
      for (const [index, trace] of traces.entries()) {
        yield* target.saveTrace(trace);
        const file = path.join(tracesDir, `${trace.sessionId}.json`);
        yield* fs(() => utimes(file, base + index * 10, base + index * 10));
      }
    });

  it.effect("keeps the newest traces and deletes the oldest beyond the limit", () =>
    Effect.gen(function* () {
      const { store: limited, tracesDir } = yield* setup({ maxTraces: 2 });
      const [a, b, c] = [makeTrace(), makeTrace(), makeTrace()];
      yield* saveAged(limited, tracesDir, [a, b]);
      yield* limited.saveTrace(c); // newest mtime (now) → triggers prune of the oldest

      const ids = (yield* limited.listTraces).map((t) => t.sessionId).sort();
      expect(ids).toEqual([b.sessionId, c.sessionId].sort());
    }),
  );

  it.effect("never prunes the sample traces", () =>
    Effect.gen(function* () {
      const { store: limited, tracesDir } = yield* setup({ maxTraces: 1 });
      yield* limited.seedIfEmpty;
      const [a, b] = [makeTrace(), makeTrace()];
      yield* saveAged(limited, tracesDir, [a]);
      yield* limited.saveTrace(b);

      const ids = (yield* limited.listTraces).map((t) => t.sessionId);
      for (const sample of SAMPLE_TRACES) expect(ids).toContain(sample.sessionId);
      expect(ids).toContain(b.sessionId);
      expect(ids).not.toContain(a.sessionId);
    }),
  );
});

describe("createTraceStore (promise facade)", () => {
  it.effect("keeps the original promise API: backend(), null for unknown ids, durable round-trips", () =>
    Effect.gen(function* () {
      const dir = yield* tempDirScoped();
      const store = createTraceStore({ storage: "fs", dataDir: dir });
      expect(store.backend()).toBe("local");
      expect(createTraceStore({ storage: "auto", dataDir: dir }).backend()).toBe("local");
      expect(yield* fs(() => store.getTrace("missing"))).toBeNull();

      const trace = makeTrace({ calls: [{ name: "t", output: { ok: true } }] });
      yield* fs(() => store.saveTrace(trace));
      expect(yield* fs(() => createTraceStore({ storage: "fs", dataDir: dir }).getTrace(trace.sessionId))).toEqual(trace);
      expect((yield* fs(() => store.listForks(trace.sessionId)))).toEqual([]);
      expect((yield* fs(() => store.seedIfEmpty())).map((t) => t.sessionId)).toEqual([trace.sessionId]);
    }),
  );

  it.effect("rejects with the typed storage error itself", () =>
    Effect.gen(function* () {
      const dir = yield* tempDirScoped();
      const blocked = path.join(dir, "not-a-dir");
      yield* fs(() => writeFile(blocked, "x", "utf8"));
      const error = yield* fs(() => createTraceStore({ storage: "fs", dataDir: blocked }).saveTrace(makeTrace()).catch((e: unknown) => e));
      expect(error).toMatchObject({ _tag: "LocalFsStorageError", operation: "mkdir" });
      expect((error as Error).message).toContain("Local trace storage mkdir");
    }),
  );
});

describe("buildForkGraph", () => {
  const fork = (parentSessionId: string, createdAt: string, branchStepIndex = 1) =>
    makeTrace({ createdAt, fork: { parentSessionId, branchStepIndex, createdAt } });

  it("links every fork to its parent in a directed, acyclic graph", () => {
    const root = makeTrace();
    const a = fork(root.sessionId, "2026-12-02T00:00:00.000Z");
    const b = fork(root.sessionId, "2026-12-01T00:00:00.000Z", 3);
    const aa = fork(a.sessionId, "2026-12-03T00:00:00.000Z");
    const forkGraph = buildForkGraph([aa, b, root, a]);

    expect(Graph.nodeCount(forkGraph.graph)).toBe(4);
    expect(Graph.edgeCount(forkGraph.graph)).toBe(3);
    expect(Graph.isAcyclic(forkGraph.graph)).toBe(true);
    expect(forksOf(forkGraph, root.sessionId).map((t) => t.sessionId)).toEqual([b.sessionId, a.sessionId]);
    expect(forksOf(forkGraph, aa.sessionId)).toEqual([]);
    expect(forkLineage(forkGraph, aa.sessionId)).toEqual([root.sessionId, a.sessionId, aa.sessionId]);
    expect(forkLineage(forkGraph, root.sessionId)).toEqual([root.sessionId]);
  });

  it("labels edges with the branch step and keeps a placeholder for a missing parent", () => {
    const orphan = fork("gone", "2026-12-04T00:00:00.000Z", 2);
    const forkGraph = buildForkGraph([orphan]);
    const parentIndex = forkGraph.nodeOf.get("gone")!;
    expect(Option.getOrUndefined(Graph.getNode(forkGraph.graph, parentIndex))).toEqual({ sessionId: "gone" });
    const [edge] = [...Graph.outgoingEdges(forkGraph.graph, parentIndex)];
    expect(edge).toBeDefined();
    expect(forksOf(forkGraph, "gone").map((t) => t.sessionId)).toEqual([orphan.sessionId]);
    expect(forkLineage(forkGraph, orphan.sessionId)).toEqual(["gone", orphan.sessionId]);
  });

  it("answers an unknown session with no forks and a one-element lineage", () => {
    const forkGraph = buildForkGraph(SAMPLE_TRACES);
    expect(forksOf(forkGraph, "nope")).toEqual([]);
    expect(forkLineage(forkGraph, "nope")).toEqual(["nope"]);
    expect(forksOf(forkGraph, SAMPLE_TRACES[0]!.sessionId).map((t) => t.sessionId)).toEqual([SAMPLE_TRACES[1]!.sessionId]);
  });
});

describe("redactValue", () => {
  it("matches keys case-insensitively, ignoring - and _, exactly or as a suffix", () => {
    const out = redactValue(
      { API_KEY: 1, "x-api-key": 2, accessToken: 3, token_count: 4, nested: [{ Secret: 5 }] },
      ["apiKey", "token", "secret"],
    );
    expect(out).toEqual({
      API_KEY: "[REDACTED]",
      "x-api-key": "[REDACTED]",
      accessToken: "[REDACTED]",
      token_count: 4, // "token" is a prefix here, not a suffix
      nested: [{ Secret: "[REDACTED]" }],
    });
  });

  it("returns the input untouched when no keys are given", () => {
    const value = { apiKey: "x" };
    expect(redactValue(value, [])).toBe(value);
  });

  it("passes primitives and non-plain objects through", () => {
    const date = new Date("2026-12-08T00:00:00.000Z");
    expect(redactValue("token", ["token"])).toBe("token");
    expect(redactValue(42, ["token"])).toBe(42);
    expect(redactValue(null, ["token"])).toBeNull();
    expect((redactValue({ when: date }, ["token"]) as { when: Date }).when).toBe(date);
  });

  it("survives circular references", () => {
    const loop: Record<string, unknown> = { token: "t", name: "n" };
    loop.self = loop;
    const out = redactValue(loop, ["token"]) as Record<string, unknown>;
    expect(out.token).toBe("[REDACTED]");
    expect(out.self).toBe("[Circular]");
  });

  it("returns a deep copy rather than mutating", () => {
    const value = { a: { password: "p" } };
    const out = redactValue(value, ["password"]);
    expect(value.a.password).toBe("p");
    expect(out).not.toBe(value);
  });

  it("replaces Redacted values, nested or top-level, even with no redact keys", () => {
    expect(redactValue({ list: [Redacted.make("s1")] }, ["token"])).toEqual({ list: ["[REDACTED]"] });
    expect(redactValue(Redacted.make("s2"), [])).toBe("[REDACTED]");
  });
});

describe("SAMPLE_TRACES", () => {
  it("ships a failing parent and its counterfactual fork", () => {
    expect(SAMPLE_TRACES).toHaveLength(2);
    const [parent, fork] = SAMPLE_TRACES;
    expect(parent?.isSample).toBe(true);
    expect(fork?.isSample).toBe(true);
    expect(parent?.fork).toBeUndefined();
    expect(fork?.fork?.parentSessionId).toBe(parent?.sessionId);
    expect(parent?.status).toBe("failed");
    expect(fork?.status).not.toBe("failed");
  });

  it("is frozen so callers can't corrupt the seed data", () => {
    expect(Object.isFrozen(SAMPLE_TRACES)).toBe(true);
  });

  it("has internally consistent token series and step indices", () => {
    for (const trace of SAMPLE_TRACES) {
      const steps = trace.toolCalls.map((c) => c.stepIndex);
      expect(steps).toEqual([...steps].sort((a, b) => a - b));
      const cumulative = trace.tokenSeries.map((p) => p.cumulativeTokens);
      expect(cumulative.length).toBeGreaterThan(0);
      expect(cumulative).toEqual([...cumulative].sort((a, b) => a - b));
      expect(cumulative.at(-1)).toBeGreaterThan(0);
    }
  });
});
