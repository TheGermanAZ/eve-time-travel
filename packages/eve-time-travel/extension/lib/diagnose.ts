import { Effect, Match, Order } from "effect";
import type { TraceRecord } from "./contracts.js";
import { previewOf, safeStringify } from "./trace-builder.js";

export type FindingKind = "loop" | "tool-error" | "context-spike" | "slow-step" | "failed-run";

export interface TraceFinding {
  readonly kind: FindingKind;
  readonly severity: "high" | "medium" | "low";
  readonly stepIndexes: readonly number[];
  readonly message: string;
  /** A concrete fork to try from the time-travel UI or API. */
  readonly suggestedFork?: {
    readonly branchStepIndex: number;
    readonly overrideToolName?: string;
    readonly injectedSteering?: string;
  };
}

const SPIKE_BYTES = 100_000;
const SPIKE_SHARE = 0.3;
const SLOW_MS = 8_000;

/** Heuristic findings for a trace, most severe first. */
export function diagnoseTrace(trace: TraceRecord): TraceFinding[] {
  const findings: TraceFinding[] = [];
  const calls = trace.toolCalls;

  // Loops: runs of the same tool with the same input.
  for (let i = 0; i < calls.length; ) {
    let j = i + 1;
    const sig = `${calls[i]!.name}:${safeStringify(calls[i]!.input)}`;
    while (j < calls.length && `${calls[j]!.name}:${safeStringify(calls[j]!.input)}` === sig) j++;
    if (j - i >= 2) {
      const run = calls.slice(i, j);
      const failures = run.filter((c) => c.status === "failed").length;
      findings.push({
        kind: "loop",
        severity: Match.value(j - i).pipe(
          Match.when((runLength) => runLength >= 3, () => "high" as const),
          Match.orElse(() => "medium" as const),
        ),
        stepIndexes: run.map((c) => c.stepIndex),
        message: `${calls[i]!.name} was called ${j - i}× in a row with identical input (${failures} failed).`,
        suggestedFork: {
          branchStepIndex: calls[i]!.stepIndex,
          overrideToolName: calls[i]!.name,
          injectedSteering: `If ${calls[i]!.name} fails, retry at most once, then continue without it and tell the user.`,
        },
      });
    }
    i = j;
  }

  // Tool errors.
  for (const call of calls.filter((c) => c.status === "failed")) {
    findings.push({
      kind: "tool-error",
      severity: call.stepIndex === calls.length - 1 ? "high" : "medium",
      stepIndexes: [call.stepIndex],
      message: `${call.name} failed at step ${call.stepIndex}: ${call.error ?? "unknown error"}`,
      suggestedFork: { branchStepIndex: call.stepIndex, overrideToolName: call.name },
    });
  }

  // Context spikes: one result that dominates what entered context.
  const totalBytes = calls.reduce((s, c) => s + (c.bytesInContext ?? 0), 0);
  for (const call of calls) {
    const bytes = call.bytesInContext ?? 0;
    if (bytes >= SPIKE_BYTES && (totalBytes === 0 || bytes / totalBytes >= SPIKE_SHARE)) {
      findings.push({
        kind: "context-spike",
        severity: bytes >= 400_000 ? "high" : "medium",
        stepIndexes: [call.stepIndex],
        message: `${call.name} put ${Math.round(bytes / 1000)} KB (~${Math.round(bytes / 4000)}k tokens) into context at step ${call.stepIndex}.`,
        suggestedFork: {
          branchStepIndex: call.stepIndex,
          overrideToolName: call.name,
          injectedSteering: `Summarize ${call.name} results before using them; never load raw bulk data into context.`,
        },
      });
    }
  }
  for (let k = 1; k < trace.tokenSeries.length; k++) {
    const prev = trace.tokenSeries[k - 1]!;
    const point = trace.tokenSeries[k]!;
    if (point.inputTokens >= 50_000 && point.inputTokens >= prev.inputTokens * 3) {
      const already = findings.some((f) => f.kind === "context-spike" && f.stepIndexes.includes(prev.stepIndex));
      if (!already) {
        findings.push({
          kind: "context-spike",
          severity: "medium",
          stepIndexes: [prev.stepIndex, point.stepIndex],
          message: `Input tokens jumped from ${prev.inputTokens.toLocaleString("en-US")} to ${point.inputTokens.toLocaleString("en-US")} after step ${prev.stepIndex} (${prev.label}).`,
        });
      }
    }
  }

  for (const call of calls) {
    if ((call.durationMs ?? 0) >= SLOW_MS) {
      findings.push({
        kind: "slow-step",
        severity: "low",
        stepIndexes: [call.stepIndex],
        message: `${call.name} took ${((call.durationMs ?? 0) / 1000).toFixed(1)}s at step ${call.stepIndex}.`,
      });
    }
  }

  if (trace.status === "failed") {
    findings.push({
      kind: "failed-run",
      severity: "high",
      stepIndexes: calls.length > 0 ? [calls.length - 1] : [],
      message: `The run failed. Last reply: ${previewOf({ output: trace.assistantReplies.at(-1) ?? "(none)" }, 200)}`,
    });
  }

  return findings.sort(BY_SEVERITY_THEN_STEP);
}

const SEVERITY_RANK = { high: 0, medium: 1, low: 2 } as const;

/** Most severe first, then earliest step first. */
const BY_SEVERITY_THEN_STEP: Order.Order<TraceFinding> = Order.combine(
  Order.mapInput(Order.Number, (f: TraceFinding) => SEVERITY_RANK[f.severity]),
  Order.mapInput(Order.Number, (f: TraceFinding) => f.stepIndexes[0] ?? 0),
);

/** {@link summarizeTrace} as a traced Effect (`time-travel.diagnose` span). */
export const summarizeTraceEffect = (trace: TraceRecord, options: { readonly previewChars?: number } = {}) =>
  Effect.sync(() => summarizeTrace(trace, options)).pipe(
    Effect.tap((summary) => Effect.annotateCurrentSpan({ findings: summary.findings.length })),
    Effect.withSpan("time-travel.diagnose", { attributes: { sessionId: trace.sessionId } }),
  );

/** A model-sized view of a trace: metadata, one line per step, and findings. */
export function summarizeTrace(trace: TraceRecord, options: { readonly previewChars?: number } = {}) {
  const max = options.previewChars ?? 240;
  return {
    sessionId: trace.sessionId,
    title: trace.title,
    agentName: trace.agentName,
    model: trace.model,
    status: trace.status,
    createdAt: trace.createdAt,
    totalTokens: trace.totalTokensIn + trace.totalTokensOut,
    totalDurationMs: trace.totalDurationMs,
    ...(trace.fork ? { fork: { ...trace.fork, overrideToolOutput: previewOf({ output: trace.fork.overrideToolOutput }, max) } } : {}),
    userPrompts: trace.userPrompts,
    finalReply: trace.assistantReplies.at(-1) ?? null,
    steps: trace.toolCalls.map((call) => ({
      stepIndex: call.stepIndex,
      tool: call.name,
      status: call.status,
      input: previewOf({ output: call.input }, max),
      result: previewOf(call, max) ?? null,
      durationMs: call.durationMs ?? null,
      bytesInContext: call.bytesInContext ?? null,
      inputTokens: trace.tokenSeries.find((p) => p.stepIndex === call.stepIndex)?.inputTokens ?? null,
    })),
    findings: diagnoseTrace(trace),
  };
}
