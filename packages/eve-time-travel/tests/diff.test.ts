import { describe, expect, it } from "@effect/vitest";
import { diffTraces } from "../extension/lib/diff";
import { SAMPLE_TRACES } from "../extension/lib/store";
import { makeTrace, type CallSpec } from "./fixtures";

const telemetry: CallSpec = { name: "fetch_service_telemetry", input: { service: "checkout-api" }, output: { p95Ms: 412 } };
const logs: CallSpec = { name: "query_error_logs", input: { service: "checkout-api" }, output: { total: 31 } };
const health: CallSpec = { name: "check_release_health", input: { service: "checkout-api" }, output: { verdict: "hold" } };

describe("diffTraces", () => {
  it("reports no divergence for identical trajectories", () => {
    const base = makeTrace({ calls: [telemetry, logs, health] });
    const fork = { ...base, sessionId: "fork-identical" };

    const diff = diffTraces(base, fork);
    expect(diff.baseSessionId).toBe(base.sessionId);
    expect(diff.forkSessionId).toBe("fork-identical");
    expect(diff.firstDivergentStep).toBeNull();
    expect(diff.tokenDelta).toBe(0);
    expect(diff.durationDeltaMs).toBe(0);
    expect(diff.outcomeChanged).toBe(false);
    expect(diff.steps.map((s) => s.status)).toEqual(["identical", "identical", "identical"]);
    expect(diff.steps.every((s) => s.tokenDelta === 0 && s.durationDeltaMs === 0)).toBe(true);
  });

  it("marks a step whose output changed as modified and points at it", () => {
    const base = makeTrace({ calls: [telemetry, logs, health] });
    const fork = makeTrace({ calls: [telemetry, { ...logs, output: { total: 0 } }, health] });

    const diff = diffTraces(base, fork);
    expect(diff.firstDivergentStep).toBe(1);
    expect(diff.steps[1]).toMatchObject({
      stepIndex: 1,
      status: "modified",
      baseTool: "query_error_logs",
      forkTool: "query_error_logs",
    });
    expect(diff.steps[1]?.summary).toContain("output changed");
    expect(diff.steps[1]?.baseOutputPreview).toContain("31");
    expect(diff.steps[1]?.forkOutputPreview).toContain("0");
    expect(diff.steps[0]?.status).toBe("identical");
    expect(diff.steps[2]?.status).toBe("identical");
  });

  it("pairs a same-named tool with new input as modified, not remove + add", () => {
    const base = makeTrace({ calls: [telemetry] });
    const fork = makeTrace({ calls: [{ ...telemetry, input: { service: "payments-worker" } }] });

    const diff = diffTraces(base, fork);
    expect(diff.steps).toHaveLength(1);
    expect(diff.steps[0]?.status).toBe("modified");
    expect(diff.steps[0]?.summary).toContain("input changed");
  });

  it("keeps later steps aligned when the fork drops a retry", () => {
    // A retry shares (name, input) with the attempt that succeeded, so exactly one base
    // telemetry call is unmatched; everything after it must still line up.
    const failedAttempt: CallSpec = { ...telemetry, output: undefined, error: "Upstream503: flaky", durationMs: 5000 };
    const base = makeTrace({ calls: [failedAttempt, telemetry, logs] });
    const fork = makeTrace({ calls: [telemetry, logs] });

    const diff = diffTraces(base, fork);
    expect(diff.steps).toHaveLength(3);
    expect(diff.steps.filter((s) => s.status === "removed")).toHaveLength(1);
    expect(diff.steps.filter((s) => s.status === "added")).toHaveLength(0);
    const removed = diff.steps.find((s) => s.status === "removed")!;
    expect(removed.baseTool).toBe("fetch_service_telemetry");
    expect(removed.forkTool).toBeUndefined();
    expect(removed.tokenDelta).toBeLessThan(0);
    expect(diff.steps.at(-1)).toMatchObject({ status: "identical", baseTool: "query_error_logs", forkTool: "query_error_logs" });
    expect(diff.firstDivergentStep).toBe(0);
  });

  it("reports a skipped failing step as removed with its cost", () => {
    const flaky: CallSpec = { name: "query_error_logs", input: { flaky: true }, error: "Upstream503: flaky", durationMs: 5000 };
    const base = makeTrace({ calls: [telemetry, flaky, health] });
    const fork = makeTrace({ calls: [telemetry, health] });

    const diff = diffTraces(base, fork);
    expect(diff.steps.map((s) => s.status)).toEqual(["identical", "removed", "identical"]);
    expect(diff.steps[1]).toMatchObject({ baseTool: "query_error_logs", durationDeltaMs: -5000 });
    expect(diff.steps[1]?.summary).toContain("failed in base");
    expect(diff.firstDivergentStep).toBe(1);
  });

  it("reports steps that only the fork took as added", () => {
    const base = makeTrace({ calls: [telemetry] });
    const fork = makeTrace({ calls: [telemetry, health] });

    const diff = diffTraces(base, fork);
    expect(diff.steps.map((s) => s.status)).toEqual(["identical", "added"]);
    const added = diff.steps[1]!;
    expect(added.forkTool).toBe("check_release_health");
    expect(added.baseTool).toBeUndefined();
    expect(added.tokenDelta).toBeGreaterThan(0);
    expect(added.summary).toContain("adds check_release_health");
    expect(diff.firstDivergentStep).toBe(1);
  });

  it("computes token and duration deltas from trace totals (fork − base)", () => {
    const base = makeTrace({ calls: [telemetry, logs, health] });
    const fork = makeTrace({ calls: [telemetry] });

    const diff = diffTraces(base, fork);
    expect(diff.tokenDelta).toBe(
      fork.totalTokensIn + fork.totalTokensOut - (base.totalTokensIn + base.totalTokensOut),
    );
    expect(diff.tokenDelta).toBeLessThan(0);
    expect(diff.durationDeltaMs).toBe(fork.totalDurationMs - base.totalDurationMs);
  });

  it("flags an outcome change when the final status differs", () => {
    const base = makeTrace({ status: "failed", calls: [telemetry] });
    const fork = makeTrace({ status: "completed", calls: [telemetry] });

    const diff = diffTraces(base, fork);
    expect(diff.outcomeChanged).toBe(true);
    expect(diff.baseStatus).toBe("failed");
    expect(diff.forkStatus).toBe("completed");
    // No step changed, so divergence is reported after the last step.
    expect(diff.firstDivergentStep).toBe(1);
  });

  it("reports divergence after the last step when only the reply differs", () => {
    const base = makeTrace({ calls: [telemetry, logs], assistantReplies: ["first", "Hold the release."] });
    const fork = makeTrace({ calls: [telemetry, logs], assistantReplies: ["Ship it."] });

    const diff = diffTraces(base, fork);
    expect(diff.outcomeChanged).toBe(false);
    expect(diff.firstDivergentStep).toBe(2);
    expect(diff.replyDiff).toEqual({ baseReply: "Hold the release.", forkReply: "Ship it." });
  });

  it("handles traces without tool calls or replies", () => {
    const base = makeTrace({ assistantReplies: [] });
    const fork = makeTrace({ assistantReplies: [] });

    const diff = diffTraces(base, fork);
    expect(diff.steps).toEqual([]);
    expect(diff.firstDivergentStep).toBeNull();
    expect(diff.replyDiff).toEqual({ baseReply: "", forkReply: "" });
  });

  it("notes context-size changes for the same step", () => {
    const base = makeTrace({ calls: [{ ...logs, bytesInContext: 684_000 }] });
    const fork = makeTrace({ calls: [{ ...logs, output: { total: 31, summarized: true }, bytesInContext: 2_000 }] });

    const diff = diffTraces(base, fork);
    expect(diff.steps[0]?.summary).toMatch(/684 KB → 2 KB in context/);
  });

  it("explains the bundled sample fork as a fix", () => {
    const [parent, fork] = SAMPLE_TRACES;
    const diff = diffTraces(parent!, fork!);

    expect(diff.outcomeChanged).toBe(true);
    expect(diff.baseStatus).toBe("failed");
    expect(diff.firstDivergentStep).not.toBeNull();
    expect(diff.steps.some((s) => s.status !== "identical")).toBe(true);
    expect(diff.replyDiff.forkReply).not.toBe(diff.replyDiff.baseReply);
  });

  it("is antisymmetric in its deltas", () => {
    const a = makeTrace({ calls: [telemetry, logs] });
    const b = makeTrace({ calls: [telemetry] });
    const ab = diffTraces(a, b);
    const ba = diffTraces(b, a);
    expect(ab.tokenDelta).toBe(-ba.tokenDelta);
    expect(ab.durationDeltaMs).toBe(-ba.durationDeltaMs);
    expect(ab.steps.filter((s) => s.status === "removed")).toHaveLength(
      ba.steps.filter((s) => s.status === "added").length,
    );
  });
});
