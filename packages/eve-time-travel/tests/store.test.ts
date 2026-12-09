import { readdir, readFile, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TraceRecord } from "../extension/lib/contracts";
import { SAMPLE_TRACES, createTraceStore, redactValue, type TraceStore } from "../extension/lib/store";
import { makeTrace, tempDir } from "./fixtures";

let dir: string;
let cleanup: () => Promise<void>;
let store: TraceStore;

const tracesDir = () => path.join(dir, "traces");

beforeEach(async () => {
  ({ dir, cleanup } = await tempDir());
  vi.stubEnv("BLOB_READ_WRITE_TOKEN", "");
  vi.stubEnv("EVE_TIME_TRAVEL_DATA_DIR", "");
  store = createTraceStore({ storage: "fs", dataDir: dir });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await cleanup();
});

describe("createTraceStore (local fs backend)", () => {
  it("reports the local backend", () => {
    expect(store.backend()).toBe("local");
  });

  it("uses the local backend under storage: auto when no Blob token is set", () => {
    expect(createTraceStore({ storage: "auto", dataDir: dir }).backend()).toBe("local");
  });

  it("returns an empty list and null for unknown ids before anything is saved", async () => {
    await expect(store.listTraces()).resolves.toEqual([]);
    await expect(store.getTrace("missing")).resolves.toBeNull();
    await expect(store.listForks("missing")).resolves.toEqual([]);
  });

  it("round-trips a saved trace through disk", async () => {
    const trace = makeTrace({ calls: [{ name: "fetch_service_telemetry", input: { service: "checkout-api" }, output: { p95Ms: 412 } }] });
    await store.saveTrace(trace);

    const loaded = await store.getTrace(trace.sessionId);
    expect(loaded).toEqual(trace);

    // A brand-new store over the same directory sees the same data: it really is durable.
    const reopened = createTraceStore({ storage: "fs", dataDir: dir });
    await expect(reopened.getTrace(trace.sessionId)).resolves.toEqual(trace);
  });

  it("writes one JSON file per trace and leaves no temp files behind", async () => {
    await store.saveTrace(makeTrace());
    await store.saveTrace(makeTrace());
    const files = await readdir(tracesDir());
    expect(files).toHaveLength(2);
    expect(files.every((name) => name.endsWith(".json"))).toBe(true);
  });

  it("overwrites a trace saved again under the same session id", async () => {
    const trace = makeTrace({ status: "running" });
    await store.saveTrace(trace);
    await store.saveTrace({ ...trace, status: "completed", updatedAt: "2027-01-01T00:00:00.000Z" });

    const all = await store.listTraces();
    expect(all).toHaveLength(1);
    expect(all[0]?.status).toBe("completed");
  });

  it("lists traces most recently updated first", async () => {
    const older = makeTrace({ updatedAt: "2026-12-01T00:00:00.000Z" });
    const newest = makeTrace({ updatedAt: "2026-12-03T00:00:00.000Z" });
    const middle = makeTrace({ updatedAt: "2026-12-02T00:00:00.000Z" });
    for (const trace of [older, newest, middle]) await store.saveTrace(trace);

    const ids = (await store.listTraces()).map((t) => t.sessionId);
    expect(ids).toEqual([newest.sessionId, middle.sessionId, older.sessionId]);
  });

  it("stores session ids with path separators safely inside the data dir", async () => {
    const hostile = makeTrace({ sessionId: "../../escape/../me" });
    await store.saveTrace(hostile);

    await expect(store.getTrace("../../escape/../me")).resolves.toMatchObject({ sessionId: "../../escape/../me" });
    const files = await readdir(tracesDir());
    expect(files).toHaveLength(1);
    expect(files[0]).not.toContain("/");
    // Nothing was written outside the temp directory's traces folder.
    expect(await readdir(dir)).toEqual(["traces"]);
  });

  it("keeps distinct unsafe ids distinct", async () => {
    await store.saveTrace(makeTrace({ sessionId: "a/b" }));
    await store.saveTrace(makeTrace({ sessionId: "a:b" }));
    expect((await store.listTraces()).map((t) => t.sessionId).sort()).toEqual(["a/b", "a:b"]);
  });

  it("skips unreadable trace files instead of failing the whole list", async () => {
    const good = makeTrace();
    await store.saveTrace(good);
    await writeFile(path.join(tracesDir(), "corrupt.json"), "{ not json", "utf8");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const all = await store.listTraces();
    expect(all.map((t) => t.sessionId)).toEqual([good.sessionId]);
    expect(warn).toHaveBeenCalled();
  });

  it("falls back to EVE_TIME_TRAVEL_DATA_DIR when no dataDir is passed", async () => {
    vi.stubEnv("EVE_TIME_TRAVEL_DATA_DIR", dir);
    const envStore = createTraceStore({ storage: "fs" });
    const trace = makeTrace();
    await envStore.saveTrace(trace);
    await expect(store.getTrace(trace.sessionId)).resolves.toEqual(trace);
  });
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

  it("redacts sensitive keys in inputs, outputs, and event payloads before persisting", async () => {
    const trace = secretTrace();
    const saved = await store.saveTrace(trace);

    const call = saved.toolCalls[0]!;
    expect(call.input).toEqual({
      url: "https://partner.example",
      apiKey: "[REDACTED]",
      headers: { Authorization: "[REDACTED]" },
    });
    expect(call.output).toEqual({ ok: true, session: { accessToken: "[REDACTED]", user: "ada" } });
    expect(saved.events[0]?.payload).toEqual({ password: "[REDACTED]", n: 1 });

    const raw = await readFile(path.join(tracesDir(), `${trace.sessionId}.json`), "utf8");
    expect(raw).not.toContain("sk-live-123");
    expect(raw).not.toContain("tok-999");
    expect(raw).not.toContain("hunter2");
    expect(await store.getTrace(trace.sessionId)).toEqual(saved);
  });

  it("does not mutate the caller's trace", async () => {
    const trace = secretTrace();
    const before = structuredClone(trace);
    await store.saveTrace(trace);
    expect(trace).toEqual(before);
  });

  it("honors custom redactKeys, including an empty list", async () => {
    const plain = createTraceStore({ storage: "fs", dataDir: dir, redactKeys: [] });
    const trace = secretTrace();
    const saved = await plain.saveTrace(trace);
    expect(saved.toolCalls[0]?.input).toMatchObject({ apiKey: "sk-live-123" });

    const custom = createTraceStore({ storage: "fs", dataDir: dir, redactKeys: ["user"] });
    const saved2 = await custom.saveTrace(makeTrace({ calls: [{ name: "t", output: { user: "ada", apiKey: "keep" } }] }));
    expect(saved2.toolCalls[0]?.output).toEqual({ user: "[REDACTED]", apiKey: "keep" });
  });

  it("redacts a fork's override output", async () => {
    const parent = makeTrace();
    const fork = makeTrace({
      fork: {
        parentSessionId: parent.sessionId,
        branchStepIndex: 0,
        overrideToolOutput: { secret: "shh", visible: 1 },
        createdAt: "2026-12-01T00:00:00.000Z",
      },
    });
    const saved = await store.saveTrace(fork);
    expect(saved.fork?.overrideToolOutput).toEqual({ secret: "[REDACTED]", visible: 1 });
  });
});

describe("listForks", () => {
  it("returns only direct forks of the parent, oldest first", async () => {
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
    for (const trace of [parent, other, late, early, unrelated]) await store.saveTrace(trace);

    const forks = await store.listForks(parent.sessionId);
    expect(forks.map((t) => t.sessionId)).toEqual([early.sessionId, late.sessionId]);
  });
});

describe("seedIfEmpty", () => {
  it("seeds the sample traces into an empty store and returns them", async () => {
    const seeded = await store.seedIfEmpty();
    expect(seeded.map((t) => t.sessionId).sort()).toEqual(SAMPLE_TRACES.map((t) => t.sessionId).sort());
    expect(seeded.every((t) => t.isSample)).toBe(true);
  });

  it("is idempotent", async () => {
    await store.seedIfEmpty();
    const again = await store.seedIfEmpty();
    expect(again).toHaveLength(SAMPLE_TRACES.length);
  });

  it("does not seed a store that already holds traces", async () => {
    const mine = makeTrace();
    await store.saveTrace(mine);
    const listed = await store.seedIfEmpty();
    expect(listed.map((t) => t.sessionId)).toEqual([mine.sessionId]);
  });
});

describe("pruning (maxTraces)", () => {
  /** Saves traces with strictly increasing file mtimes so pruning order is deterministic. */
  async function saveAged(target: TraceStore, traces: readonly TraceRecord[]) {
    const base = Date.now() / 1000 - 1000;
    for (const [index, trace] of traces.entries()) {
      await target.saveTrace(trace);
      const file = path.join(tracesDir(), `${trace.sessionId}.json`);
      await utimes(file, base + index * 10, base + index * 10);
    }
  }

  it("keeps the newest traces and deletes the oldest beyond the limit", async () => {
    const limited = createTraceStore({ storage: "fs", dataDir: dir, maxTraces: 2 });
    const [a, b, c] = [makeTrace(), makeTrace(), makeTrace()];
    await saveAged(limited, [a, b]);
    await limited.saveTrace(c); // newest mtime (now) → triggers prune of the oldest

    const ids = (await limited.listTraces()).map((t) => t.sessionId).sort();
    expect(ids).toEqual([b.sessionId, c.sessionId].sort());
  });

  it("never prunes the sample traces", async () => {
    const limited = createTraceStore({ storage: "fs", dataDir: dir, maxTraces: 1 });
    await limited.seedIfEmpty();
    const [a, b] = [makeTrace(), makeTrace()];
    await saveAged(limited, [a]);
    await limited.saveTrace(b);

    const ids = (await limited.listTraces()).map((t) => t.sessionId);
    for (const sample of SAMPLE_TRACES) expect(ids).toContain(sample.sessionId);
    expect(ids).toContain(b.sessionId);
    expect(ids).not.toContain(a.sessionId);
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
