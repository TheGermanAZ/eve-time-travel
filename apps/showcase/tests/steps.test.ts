import { describe, expect, it } from "vitest";
import { buildSteps, focusStep, runOutcome } from "../app/_lib/steps";
import { makeTrace } from "./fixtures";

describe("buildSteps", () => {
  it("flattens a trace into one entry per step, in order, with relative timing and tokens", () => {
    const trace = makeTrace({
      calls: [{ name: "fetch_service_telemetry" }, { name: "query_error_logs", durationMs: 250 }, { name: "verdict" }],
    });
    const steps = buildSteps(trace);
    expect(steps.map((step) => [step.position, step.stepIndex, step.name])).toEqual([
      [0, 0, "fetch_service_telemetry"],
      [1, 1, "query_error_logs"],
      [2, 2, "verdict"],
    ]);
    expect(steps[1]!.startMs).toBe(100);
    expect(steps[1]!.durationMs).toBe(250);
    expect(steps[1]!.tokens).toBe(2100);
    expect(steps.map((step) => step.state)).toEqual(["ok", "ok", "completed"]);
  });

  it("marks a failed tool call as an error station and focuses it", () => {
    const trace = makeTrace({
      status: "failed",
      calls: [{ name: "fetch_service_telemetry" }, { name: "query_error_logs", error: "503 upstream" }, { name: "verdict" }],
    });
    const steps = buildSteps(trace);
    expect(steps[1]!.state).toBe("error");
    expect(steps[1]!.detail).toBe("503 upstream");
    expect(steps[1]!.output).toBe("503 upstream");
    expect(steps[2]!.state).toBe("incomplete");
    expect(focusStep(steps)?.stepIndex).toBe(1);
  });

  it("shows the fork's overridden step as an override station", () => {
    const trace = makeTrace({
      calls: [{ name: "fetch_service_telemetry" }, { name: "query_error_logs", output: { status: 200 } }],
      fork: { parentSessionId: "session-base", branchStepIndex: 1, overrideToolName: "query_error_logs", createdAt: "2026-12-01T12:00:00.000Z" },
    });
    expect(buildSteps(trace)[1]!.state).toBe("override");
  });

  it("returns no steps for an empty trace", () => {
    const steps = buildSteps(makeTrace());
    expect(steps).toEqual([]);
    expect(focusStep(steps)).toBeUndefined();
  });
});

describe("runOutcome", () => {
  it("maps run status onto a lamp tone", () => {
    expect(runOutcome("completed").tone).toBe("ok");
    expect(runOutcome("failed").tone).toBe("bad");
    expect(runOutcome("paused")).toEqual({ tone: "wait", label: "Waiting for approval" });
  });
});
