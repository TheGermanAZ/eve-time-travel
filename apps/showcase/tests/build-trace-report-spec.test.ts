import type { Spec } from "@json-render/core";
import { Result, Schema } from "effect";
import { describe, expect, it } from "vitest";
import { buildTraceReportSpec, REPORT_COMPONENT_TYPES, ReportSpecSchema, traceReportCatalog } from "../app/_lib/gen-ui";
import { makeDiff, makeTrace } from "./fixtures";

const typesIn = (spec: Spec) => Object.values(spec.elements).map((element) => element.type);
const propsOf = (spec: Spec, key: string) => spec.elements[key]?.props as Record<string, unknown>;

describe("buildTraceReportSpec", () => {
  const trace = makeTrace({
    calls: [{ name: "fetch_service_telemetry" }, { name: "query_error_logs", error: "503 upstream" }],
    status: "failed",
  });

  it("returns a spec that decodes with the Effect schema and the json-render catalog", () => {
    const spec = buildTraceReportSpec(trace, null);
    expect(Result.isSuccess(Schema.decodeUnknownResult(ReportSpecSchema)(spec))).toBe(true);
    const checked = traceReportCatalog.validate(spec);
    expect(checked.error?.message).toBeUndefined();
    expect(checked.success).toBe(true);
  });

  it("only uses catalog components and resolvable children", () => {
    const spec = buildTraceReportSpec(trace, makeDiff());
    for (const type of typesIn(spec)) expect(REPORT_COMPONENT_TYPES).toContain(type);
    for (const element of Object.values(spec.elements)) {
      for (const child of element.children ?? []) expect(spec.elements).toHaveProperty(child);
    }
    expect(spec.elements[spec.root]?.type).toBe("Card");
  });

  it("flags a failed run with the failing tool names", () => {
    const outcome = propsOf(buildTraceReportSpec(trace, null), "outcome");
    expect(outcome.type).toBe("error");
    expect(outcome.message).toContain("query_error_logs");
  });

  it("measures peak context against the budget", () => {
    const progress = propsOf(buildTraceReportSpec(trace, null), "context-progress");
    // Peak cumulative tokens: (1000 + 100) + (2000 + 100) = 3200 of 200K = 1.6%.
    expect(progress.value).toBe(1.6);
  });

  it("asks for a diff when none is selected, and summarizes one when it is", () => {
    const without = buildTraceReportSpec(trace, null);
    expect(without.elements).toHaveProperty("diff-empty");
    expect(without.elements).not.toHaveProperty("diff-steps");

    const withDiff = buildTraceReportSpec(trace, makeDiff());
    const steps = propsOf(withDiff, "diff-steps").items as ReadonlyArray<{ title: string; content: string }>;
    expect(steps).toHaveLength(1); // identical steps are left out
    expect(steps[0]?.title).toContain("Step 1 · modified");
    expect(steps[0]?.content).toContain("cached snapshot");
    expect(propsOf(withDiff, "diff-outcome").text).toBe("outcome changed");
  });

  it("is deterministic", () => {
    expect(buildTraceReportSpec(trace, makeDiff())).toEqual(buildTraceReportSpec(trace, makeDiff()));
  });

  it("adds fork lineage for a forked trace", () => {
    const fork = makeTrace({
      calls: [{ name: "fetch_service_telemetry" }],
      fork: {
        parentSessionId: "session-parent-1234567",
        branchStepIndex: 1,
        overrideToolName: "query_error_logs",
        createdAt: "2026-12-01T12:05:00.000Z",
      },
    });
    const lineage = propsOf(buildTraceReportSpec(fork, null), "lineage");
    expect(lineage.title).toContain("at step 1");
    expect(lineage.message).toContain("overrode query_error_logs");
  });
});
