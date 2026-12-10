import { describe, expect, it } from "vitest";
import { alignSteps, axisScale, buildTimeline, formatTick, lastFailedStep, lcsAlign } from "../app/_lib/timeline";
import { makeDiff, makeTrace } from "./fixtures";

describe("axisScale", () => {
  it("rounds the axis end up to a whole tick near the target count", () => {
    expect(axisScale(35_200, 8)).toEqual({ max: 40_000, tick: 5000 });
    expect(axisScale(450, 6)).toEqual({ max: 500, tick: 100 });
  });

  it("keeps at least one tick for an empty run", () => {
    expect(axisScale(0, 8)).toEqual({ max: 100, tick: 100 });
  });
});

describe("formatTick", () => {
  it("shows tenths under one-second ticks and whole seconds otherwise", () => {
    expect(formatTick(300, 100)).toBe("0.3s");
    expect(formatTick(25_000, 5000)).toBe("25s");
    expect(formatTick(120_000, 60_000)).toBe("2m");
  });
});

describe("buildTimeline", () => {
  it("places each step on the run's own clock and finds the failing step", () => {
    const trace = makeTrace({
      status: "failed",
      calls: [{ name: "fetch_service_telemetry" }, { name: "query_error_logs", error: "503 upstream", durationMs: 250 }],
    });
    const timeline = buildTimeline(trace);
    expect(timeline.steps.map((step) => [step.stepIndex, step.toolAt, step.toolMs])).toEqual([
      [0, 0, 100],
      [1, 100, 250],
    ]);
    expect(timeline.durationMs).toBe(350);
    expect(timeline.steps[1]!.error).toBe("503 upstream");
    expect(lastFailedStep(timeline)).toBe(1);
  });
});

describe("alignSteps", () => {
  it("pairs base and fork steps, letting added rows consume only the fork", () => {
    const base = buildTimeline(makeTrace({ calls: [{ name: "a" }, { name: "b" }] }));
    const fork = buildTimeline(makeTrace({ calls: [{ name: "a" }, { name: "retry" }, { name: "b" }] }));
    const diff = makeDiff({
      steps: [
        { stepIndex: 0, status: "identical", tokenDelta: 0, durationDeltaMs: 0, summary: "same", baseTool: "a", forkTool: "a" },
        { stepIndex: 1, status: "added", tokenDelta: 100, durationDeltaMs: 100, summary: "new", forkTool: "retry" },
        { stepIndex: 2, status: "modified", tokenDelta: 0, durationDeltaMs: 0, summary: "same tool", baseTool: "b", forkTool: "b" },
      ],
    });
    const rows = alignSteps(diff, base, fork);
    expect(rows.map((row) => [row.base?.name ?? null, row.fork?.name ?? null])).toEqual([
      ["a", "a"],
      [null, "retry"],
      ["b", "b"],
    ]);
  });
});

describe("lcsAlign", () => {
  it("marks removed lines on the left and added lines on the right", () => {
    const [left, right] = lcsAlign(["{", '"a": 1', "}"], ["{", '"b": 2', "}"]);
    expect(left).toEqual([["=", "{"], ["-", '"a": 1'], ["=", "}"]]);
    expect(right).toEqual([["=", "{"], ["+", '"b": 2'], ["=", "}"]]);
  });
});
