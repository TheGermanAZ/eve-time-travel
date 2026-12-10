import type { SpanKind, SpanStatus, TraceRecord, TraceSpan, TraceToolCall } from "eve-time-travel/contracts";
import { formatBytes, formatDuration, prettyJson } from "./format";

/**
 * How a step is drawn on the rail map, the dial readout and the diff table. Each state has its
 * own station shape, so the map reads without color.
 */
export type StationState =
  | "ok"
  | "error"
  | "override"
  | "code"
  | "pending"
  | "running"
  | "skipped"
  | "incomplete"
  | "completed";

/** One trace step, flattened from its spans, tool calls and token sample. */
export interface StepEntry {
  /** Position in the step list (what the dial scrubs). */
  readonly position: number;
  /** The trace's own step index. */
  readonly stepIndex: number;
  readonly name: string;
  readonly sub?: string;
  readonly kind: SpanKind | "step";
  readonly status: SpanStatus;
  readonly state: StationState;
  /** A short status phrase, for the readout and the diff table. */
  readonly detail: string;
  /** Milliseconds from the first step's start. */
  readonly startMs: number;
  readonly durationMs: number | undefined;
  readonly tokens: number;
  readonly cumulativeTokens: number | undefined;
  readonly summary: string;
  readonly input: string;
  readonly output: string;
  readonly failed: boolean;
  readonly calls: readonly TraceToolCall[];
  readonly spans: readonly TraceSpan[];
}

function spanStart(span: { readonly startedAt: string }): number {
  return Date.parse(span.startedAt);
}

function spanEnd(span: { readonly startedAt: string; readonly finishedAt?: string; readonly durationMs?: number }): number {
  if (span.finishedAt) return Date.parse(span.finishedAt);
  return Date.parse(span.startedAt) + (span.durationMs ?? 0);
}

function rollupStatus(statuses: readonly SpanStatus[]): SpanStatus {
  if (statuses.includes("failed")) return "failed";
  if (statuses.includes("running")) return "running";
  if (statuses.includes("paused")) return "paused";
  if (statuses.length > 0 && statuses.every((status) => status === "cancelled")) return "cancelled";
  return "completed";
}

const KIND_SUB: Partial<Record<SpanKind, string>> = {
  "code-mode": "QuickJS Code Mode",
  workflow: "Workflow",
  subagent: "Subagent",
  approval: "Approval gate",
  model: "Model call",
};

/**
 * Flattens a trace into one entry per step, sorted by step index. Spans are the source of truth;
 * tool calls and token samples fill in what spans don't record.
 */
export function buildSteps(trace: TraceRecord): readonly StepEntry[] {
  const spans = trace.spans.filter((span) => span.kind !== "session" && span.kind !== "turn");
  const indexes = new Set<number>();
  for (const span of spans) indexes.add(span.stepIndex);
  for (const call of trace.toolCalls) indexes.add(call.stepIndex);
  for (const point of trace.tokenSeries) indexes.add(point.stepIndex);
  const ordered = [...indexes].sort((a, b) => a - b);

  const starts = [...spans, ...trace.toolCalls].map(spanStart).filter(Number.isFinite);
  const t0 = starts.length > 0 ? Math.min(...starts) : Date.parse(trace.createdAt);
  const branch = trace.fork?.branchStepIndex;
  const lastIndex = ordered[ordered.length - 1];

  return ordered.map((stepIndex, position): StepEntry => {
    const stepSpans = spans.filter((span) => span.stepIndex === stepIndex);
    const calls = trace.toolCalls.filter((call) => call.stepIndex === stepIndex);
    const point = trace.tokenSeries.find((sample) => sample.stepIndex === stepIndex);
    const timed = [...stepSpans, ...calls];
    const startList = timed.map(spanStart).filter(Number.isFinite);
    const endList = timed.map(spanEnd).filter(Number.isFinite);
    const start = startList.length > 0 ? Math.min(...startList) : undefined;
    const end = endList.length > 0 ? Math.max(...endList) : undefined;
    const status = rollupStatus([...stepSpans.map((span) => span.status), ...calls.map((call) => call.status)]);

    const firstCall = calls[0];
    const namedSpan = stepSpans.find((span) => span.kind !== "model") ?? stepSpans[0];
    const name = firstCall?.name ?? namedSpan?.label ?? point?.label ?? `step ${stepIndex}`;
    const isCodeMode = calls.some((call) => call.isCodeMode) || stepSpans.some((span) => span.kind === "code-mode");
    const kind: StepEntry["kind"] = isCodeMode
      ? "code-mode"
      : calls.some((call) => call.isSubagent)
        ? "subagent"
        : (namedSpan?.kind ?? "step");
    const overridden = branch === stepIndex && trace.fork?.overrideToolName !== undefined;
    const isLast = stepIndex === lastIndex;

    const tokens = point
      ? point.inputTokens + point.outputTokens
      : stepSpans.reduce((sum, span) => sum + (span.tokensIn ?? 0) + (span.tokensOut ?? 0), 0);
    const saved = calls.reduce((sum, call) => sum + (call.bytesSavedInVm ?? 0), 0);
    const error = calls.find((call) => call.error)?.error;

    let state: StationState;
    let detail: string;
    if (status === "failed") {
      state = isLast && !error ? "incomplete" : "error";
      detail = error ? error.slice(0, 80) : "Failed";
    } else if (status === "paused") {
      state = "pending";
      detail = "Waiting for approval";
    } else if (status === "running") {
      state = "running";
      detail = "Running";
    } else if (status === "cancelled") {
      state = "skipped";
      detail = "Cancelled";
    } else if (overridden) {
      state = "override";
      detail = `Override of ${trace.fork?.overrideToolName}`;
    } else if (isCodeMode) {
      state = "code";
      detail = saved > 0 ? `Kept ${formatBytes(saved)} in the VM` : "Code Mode ok";
    } else if (isLast && trace.status === "completed") {
      state = "completed";
      detail = "Completed";
    } else if (isLast && trace.status === "failed") {
      state = "incomplete";
      detail = "Run ended incomplete";
    } else {
      state = "ok";
      detail = "Ok";
    }

    const durationMs = start !== undefined && end !== undefined ? Math.max(0, end - start) : undefined;
    const summaryParts = [`${name} ${status === "completed" ? "finished" : status}`];
    if (durationMs !== undefined) summaryParts.push(`in ${formatDuration(durationMs)}`);
    if (saved > 0) summaryParts.push(`with ${formatBytes(saved)} kept out of context`);
    if (error) summaryParts.push(`: ${error}`);
    if (overridden) summaryParts.push("(output replaced by the fork)");

    return {
      position,
      stepIndex,
      name,
      sub: KIND_SUB[kind as SpanKind],
      kind,
      status,
      state,
      detail,
      startMs: start !== undefined ? Math.max(0, start - t0) : 0,
      durationMs,
      tokens,
      cumulativeTokens: point?.cumulativeTokens,
      summary: `${summaryParts.join(" ")}.`.replace(/\.\.$/, "."),
      input: firstCall ? prettyJson(firstCall.input) : "",
      output: firstCall ? (firstCall.error ?? prettyJson(firstCall.output)) : "",
      failed: status === "failed",
      calls,
      spans: stepSpans,
    };
  });
}

/** The step worth looking at first: the first failure or wait, else the last step. */
export function focusStep(steps: readonly StepEntry[]): StepEntry | undefined {
  return (
    steps.find((step) => step.state === "error" || step.state === "pending" || step.state === "running") ??
    steps[steps.length - 1]
  );
}

/** Station state for a whole run, as the outcome lamp shows it. */
export function runOutcome(status: SpanStatus): { readonly tone: "ok" | "bad" | "wait"; readonly label: string } {
  switch (status) {
    case "completed":
      return { tone: "ok", label: "Run completed" };
    case "failed":
      return { tone: "bad", label: "Run failed" };
    case "paused":
      return { tone: "wait", label: "Waiting for approval" };
    case "running":
      return { tone: "wait", label: "Run in progress" };
    case "cancelled":
      return { tone: "bad", label: "Run cancelled" };
  }
}
