import { Effect, Match } from "effect";
import type { StepDiffEntry, TraceRecord, TraceToolCall, TrajectoryDiff } from "./contracts.js";
import { previewOf, safeStringify } from "./trace-builder.js";

/**
 * Compares two trajectories step by step.
 *
 * Steps are aligned with a longest-common-subsequence over each call's
 * `(tool name, input)` signature, so a fork that drops one retry still lines up
 * every later step instead of reporting everything after it as modified.
 * Aligned pairs are `identical` when their outcome and output also match and
 * `modified` otherwise; unaligned steps are `removed` (base only) or `added`
 * (fork only).
 */
export function diffTraces(base: TraceRecord, fork: TraceRecord): TrajectoryDiff {
  const a = base.toolCalls;
  const b = fork.toolCalls;
  const sig = (call: TraceToolCall) => `${call.name}\u0000${safeStringify(call.input)}`;
  const sa = a.map(sig);
  const sb = b.map(sig);

  // lcs[i][j] = LCS length of a[i..] and b[j..]
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i]![j] = sa[i] === sb[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }

  const steps: StepDiffEntry[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const baseCall = a[i];
    const forkCall = b[j];
    const aligned = baseCall && forkCall && sa[i] === sb[j];
    // A same-named tool whose input changed pairs as `modified` rather than remove + add,
    // as long as pairing it doesn't break a longer alignment.
    const substituted =
      baseCall && forkCall && baseCall.name === forkCall.name && lcs[i + 1]![j + 1] === lcs[i]![j];
    if (baseCall && forkCall && (aligned || substituted)) {
      steps.push(pairEntry(base, fork, baseCall, forkCall));
      i++;
      j++;
    } else if (forkCall && (!baseCall || lcs[i]![j + 1]! > lcs[i + 1]![j]!)) {
      steps.push(soloEntry(fork, forkCall, "added"));
      j++;
    } else if (baseCall) {
      steps.push(soloEntry(base, baseCall, "removed"));
      i++;
    }
  }

  const baseReply = base.assistantReplies.at(-1) ?? "";
  const forkReply = fork.assistantReplies.at(-1) ?? "";
  const outcomeChanged = base.status !== fork.status;
  const firstChanged = steps.find((s) => s.status !== "identical");
  const firstDivergentStep = firstChanged
    ? firstChanged.stepIndex
    : outcomeChanged || baseReply !== forkReply
      ? Math.max(a.length, b.length)
      : null;

  return {
    baseSessionId: base.sessionId,
    forkSessionId: fork.sessionId,
    firstDivergentStep,
    tokenDelta: totalTokens(fork) - totalTokens(base),
    durationDeltaMs: fork.totalDurationMs - base.totalDurationMs,
    outcomeChanged,
    baseStatus: base.status,
    forkStatus: fork.status,
    steps,
    replyDiff: { baseReply, forkReply },
  };
}

/** {@link diffTraces} as a traced Effect (`time-travel.diff` span). */
export const diffTracesEffect = (base: TraceRecord, fork: TraceRecord): Effect.Effect<TrajectoryDiff> =>
  Effect.sync(() => diffTraces(base, fork)).pipe(
    Effect.tap((diff) => Effect.annotateCurrentSpan({ firstDivergentStep: diff.firstDivergentStep ?? -1, steps: diff.steps.length })),
    Effect.withSpan("time-travel.diff", { attributes: { baseSessionId: base.sessionId, forkSessionId: fork.sessionId } }),
  );

function totalTokens(trace: TraceRecord): number {
  return trace.totalTokensIn + trace.totalTokensOut;
}

function stepTokens(trace: TraceRecord, stepIndex: number): number {
  const point = trace.tokenSeries.find((p) => p.stepIndex === stepIndex);
  return point ? point.inputTokens + point.outputTokens : 0;
}

function pairEntry(base: TraceRecord, fork: TraceRecord, b: TraceToolCall, f: TraceToolCall): StepDiffEntry {
  const sameOutcome =
    b.name === f.name &&
    b.status === f.status &&
    b.error === f.error &&
    safeStringify(b.input) === safeStringify(f.input) &&
    safeStringify(b.output) === safeStringify(f.output);
  const changes: string[] = [];
  if (b.name !== f.name) changes.push(`tool ${b.name} → ${f.name}`);
  if (safeStringify(b.input) !== safeStringify(f.input)) changes.push("input changed");
  if (b.status !== f.status) changes.push(`${b.status} → ${f.status}`);
  if (b.status === f.status && (b.error !== f.error || safeStringify(b.output) !== safeStringify(f.output))) {
    changes.push("output changed");
  }
  const sizeNote =
    b.bytesInContext !== undefined && f.bytesInContext !== undefined && b.bytesInContext !== f.bytesInContext
      ? ` (${formatBytes(b.bytesInContext)} → ${formatBytes(f.bytesInContext)} in context)`
      : "";
  return {
    stepIndex: b.stepIndex,
    status: sameOutcome ? "identical" : "modified",
    baseTool: b.name,
    forkTool: f.name,
    ...optional("baseOutputPreview", previewOf(b)),
    ...optional("forkOutputPreview", previewOf(f)),
    tokenDelta: stepTokens(fork, f.stepIndex) - stepTokens(base, b.stepIndex),
    durationDeltaMs: (f.durationMs ?? 0) - (b.durationMs ?? 0),
    summary: sameOutcome ? `${b.name} replayed unchanged` : `${f.name}: ${changes.join(", ")}${sizeNote}`,
  };
}

function soloEntry(trace: TraceRecord, call: TraceToolCall, status: "added" | "removed"): StepDiffEntry {
  const tokens = stepTokens(trace, call.stepIndex);
  const duration = call.durationMs ?? 0;
  return {
    stepIndex: call.stepIndex,
    status,
    ...(status === "removed"
      ? { baseTool: call.name, ...optional("baseOutputPreview", previewOf(call)) }
      : { forkTool: call.name, ...optional("forkOutputPreview", previewOf(call)) }),
    tokenDelta: status === "added" ? tokens : -tokens,
    durationDeltaMs: status === "added" ? duration : -duration,
    summary: Match.value(status).pipe(
      Match.when("added", () => `Fork adds ${call.name} (${call.status})`),
      Match.when("removed", () => `Fork skips ${call.name}${call.status === "failed" ? " (failed in base)" : ""}`),
      Match.exhaustive,
    ),
  };
}

function optional<K extends string>(key: K, value: string | undefined): { [P in K]?: string } {
  return (value === undefined ? {} : { [key]: value }) as { [P in K]?: string };
}

function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  if (bytes >= 1_000) return `${Math.round(bytes / 1_000)} KB`;
  return `${bytes} B`;
}
