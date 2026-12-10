import type { SpanStatus, StepDiffEntry, TraceForkLineage, TraceRecord, TraceToolCall, TrajectoryDiff } from "eve-time-travel/contracts";
import { formatBytes, formatDuration, formatTokens, totalTokens } from "./format";
import { buildSteps, type StepEntry } from "./steps";

// Pure geometry and copy for the fork-ribbon screen: where each step sits on the run's time
// axis, how a fork lines up with its parent through the diff, and how far it peeled away.

/** One step of a run on its own time axis (milliseconds from the run's first span). */
export interface TimelineStep {
  readonly stepIndex: number;
  readonly name: string;
  readonly status: SpanStatus;
  readonly entry: StepEntry;
  /** The model call that chose this step. */
  readonly modelAt: number;
  readonly modelMs: number;
  /** The tool call (or non-model span) the step ran; absent on a reply-only step. */
  readonly toolAt: number | undefined;
  readonly toolMs: number | undefined;
  readonly call: TraceToolCall | undefined;
  readonly bytesInContext: number;
  readonly error: string | undefined;
}

export interface Timeline {
  readonly trace: TraceRecord;
  readonly steps: readonly TimelineStep[];
  readonly durationMs: number;
}

const HOT_BYTES = 100_000;

function startOf(span: { readonly startedAt: string }): number {
  return Date.parse(span.startedAt);
}

function endOf(span: { readonly startedAt: string; readonly finishedAt?: string; readonly durationMs?: number }): number {
  if (span.finishedAt) return Date.parse(span.finishedAt);
  return Date.parse(span.startedAt) + (span.durationMs ?? 0);
}

/** Lays a trace's steps on its own clock. */
export function buildTimeline(trace: TraceRecord): Timeline {
  const timed = [...trace.spans.filter((span) => span.kind !== "session" && span.kind !== "turn"), ...trace.toolCalls];
  const starts = timed.map(startOf).filter(Number.isFinite);
  const ends = timed.map(endOf).filter(Number.isFinite);
  const t0 = starts.length > 0 ? Math.min(...starts) : Date.parse(trace.createdAt);
  const lastEnd = ends.length > 0 ? Math.max(...ends) - t0 : 0;

  const steps = buildSteps(trace).map((entry): TimelineStep => {
    const model = entry.spans.find((span) => span.kind === "model");
    const call = entry.calls[0];
    const work = call ?? entry.spans.find((span) => span.kind !== "model");
    const modelAt = model ? startOf(model) - t0 : entry.startMs;
    const modelMs = model ? Math.max(0, endOf(model) - startOf(model)) : 0;
    const toolAt = work ? startOf(work) - t0 : undefined;
    const toolMs = work ? Math.max(0, endOf(work) - startOf(work)) : undefined;
    return {
      stepIndex: entry.stepIndex,
      name: entry.name,
      status: entry.status,
      entry,
      modelAt: Number.isFinite(modelAt) ? Math.max(0, modelAt) : 0,
      modelMs,
      toolAt: toolAt !== undefined && Number.isFinite(toolAt) ? Math.max(0, toolAt) : undefined,
      toolMs,
      call,
      bytesInContext: entry.calls.reduce((sum, item) => sum + (item.bytesInContext ?? 0), 0),
      error: entry.calls.find((item) => item.error)?.error,
    };
  });

  return { trace, steps, durationMs: Math.max(trace.totalDurationMs, lastEnd, 0) };
}

/** Where on the axis a step starts: its model call, which is where a fork branches. */
export function stepStart(step: TimelineStep): number {
  return step.modelAt;
}

/** The note printed after a step's bar. */
export function stepNote(step: TimelineStep): { readonly text: string; readonly tone: "err" | "hot" | "plain" } {
  const ms = step.toolMs ?? step.modelMs;
  if (step.error) return { text: `${step.error.split(":")[0]} · ${formatDuration(ms)}`, tone: "err" };
  if (step.status === "paused") return { text: "Waiting for approval", tone: "hot" };
  if (step.status === "running") return { text: "Running", tone: "hot" };
  if (step.status === "failed") return { text: `Failed · ${formatDuration(ms)}`, tone: "err" };
  if (step.bytesInContext > HOT_BYTES) return { text: `${formatBytes(step.bytesInContext)} into context`, tone: "hot" };
  if (step.entry.state === "code") return { text: step.entry.detail, tone: "plain" };
  return { text: formatDuration(ms), tone: "plain" };
}

/** A round axis end and tick spacing for `maxMs`, aiming for about `targetTicks` ticks. */
export function axisScale(maxMs: number, targetTicks: number): { readonly max: number; readonly tick: number } {
  const NICE = [100, 200, 500, 1000, 2000, 5000, 10_000, 15_000, 30_000, 60_000, 120_000, 300_000, 600_000, 1_800_000, 3_600_000];
  const span = Math.max(maxMs, 1);
  const tick = NICE.find((step) => span / step <= targetTicks) ?? NICE[NICE.length - 1]!;
  return { max: Math.max(tick, Math.ceil(span / tick) * tick), tick };
}

export function formatTick(ms: number, tick: number): string {
  if (tick < 1000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms >= 60_000 && tick >= 60_000) return `${Math.round(ms / 60_000)}m`;
  return `${Math.round(ms / 1000)}s`;
}

// ---------------------------------------------------------------------------
// Forks against their parent
// ---------------------------------------------------------------------------

/** One diff row with the base and fork steps it compares. */
export interface AlignedStep {
  readonly diff: StepDiffEntry;
  readonly base: TimelineStep | null;
  readonly fork: TimelineStep | null;
}

/**
 * Pairs the diff's rows with the steps they compare: identical and modified rows consume a step
 * on both sides, removed rows only the base, added rows only the fork.
 */
export function alignSteps(diff: TrajectoryDiff, base: Timeline, fork: Timeline): readonly AlignedStep[] {
  const rows: AlignedStep[] = [];
  let b = 0;
  let f = 0;
  for (const entry of diff.steps) {
    const baseStep = entry.status === "added" ? null : (base.steps[b++] ?? null);
    const forkStep = entry.status === "removed" ? null : (fork.steps[f++] ?? null);
    rows.push({ diff: entry, base: baseStep, fork: forkStep });
  }
  return rows;
}

/** How far a fork peeled away, 0 to 1: changed steps, token share, and a changed outcome. */
export function divergenceScore(diff: TrajectoryDiff, base: TraceRecord): number {
  const changed = diff.steps.filter((step) => step.status !== "identical").length;
  const stepShare = diff.steps.length > 0 ? changed / diff.steps.length : 0;
  const tokenShare = Math.min(1, Math.abs(diff.tokenDelta) / Math.max(1, totalTokens(base)));
  return Math.min(1, 0.3 * stepShare + 0.4 * tokenShare + 0.3 * (diff.outcomeChanged ? 1 : 0));
}

export function modelName(model: string): string {
  return model.split("/").pop() ?? model;
}

/** What a fork changed at its branch: "output", "steering", a model name, or "replay". */
export function forkChanges(lineage: TraceForkLineage): readonly string[] {
  const parts: string[] = [];
  if (lineage.overrideToolName && lineage.overrideToolOutput !== undefined) parts.push("output");
  if (lineage.injectedSteering) parts.push("steering");
  if (lineage.modelOverride) parts.push(modelName(lineage.modelOverride));
  return parts;
}

/** A fork's display title, without the "Fork: " prefix the API adds. */
export function forkTitle(trace: TraceRecord): string {
  const raw = trace.title.startsWith("Fork: ") ? trace.title.slice(6) : trace.title;
  return raw.charAt(0).toUpperCase() + raw.slice(1);
}

/** The run-on clause after "Branches at step N, where …". */
export function forkSentence(lineage: TraceForkLineage, diff: TrajectoryDiff | null): string {
  const bits: string[] = [];
  if (lineage.overrideToolName && lineage.overrideToolOutput !== undefined) bits.push(`${lineage.overrideToolName} returns a patched output`);
  if (lineage.injectedSteering) bits.push("a steering message follows the branch");
  if (lineage.modelOverride) bits.push(`${modelName(lineage.modelOverride)} takes over`);
  const change = bits.length > 0 ? bits.join(bits.length > 2 ? ", " : " and ") : "the run replays as recorded";
  if (!diff) return `${change}.`;
  const tokens =
    diff.tokenDelta === 0 ? "" : `, with ${formatTokens(Math.abs(diff.tokenDelta))} ${diff.tokenDelta < 0 ? "fewer" : "more"} tokens`;
  const outcome = diff.outcomeChanged
    ? `the run ${diff.forkStatus === "completed" ? "completes" : `ends ${diff.forkStatus}`} where the original ${diff.baseStatus}${tokens}`
    : `the outcome stays ${diff.forkStatus}${tokens}`;
  return `${change}; ${outcome}.`;
}

/** The step a run stopped on, for the run's headline. */
export function lastFailedStep(timeline: Timeline): number | undefined {
  for (let i = timeline.steps.length - 1; i >= 0; i--) {
    if (timeline.steps[i]!.status === "failed") return timeline.steps[i]!.stepIndex;
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Line and word diffs
// ---------------------------------------------------------------------------

export type DiffOp = "=" | "-" | "+";

/** LCS-aligns two token lists; each side keeps its own order, marked kept or changed. */
export function lcsAlign<T>(a: readonly T[], b: readonly T[]): [Array<[DiffOp, T]>, Array<[DiffOp, T]>] {
  const n = a.length;
  const m = b.length;
  const table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
    }
  }
  const left: Array<[DiffOp, T]> = [];
  const right: Array<[DiffOp, T]> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      left.push(["=", a[i++]!]);
      right.push(["=", b[j++]!]);
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) left.push(["-", a[i++]!]);
    else right.push(["+", b[j++]!]);
  }
  while (i < n) left.push(["-", a[i++]!]);
  while (j < m) right.push(["+", b[j++]!]);
  return [left, right];
}

/** A step's output as the lines the comparison prints. */
export function outputLines(step: TimelineStep | null): readonly string[] {
  if (!step) return [];
  if (step.error) return [`error: ${step.error}`];
  if (!step.call) return [];
  let text: string;
  try {
    text = JSON.stringify(step.call.output === undefined ? null : step.call.output, null, 2) ?? "null";
  } catch {
    text = String(step.call.output);
  }
  return text.split("\n");
}

export function oneLine(value: unknown, max = 140): string {
  let text: string;
  try {
    text = JSON.stringify(value) ?? "";
  } catch {
    text = String(value);
  }
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
