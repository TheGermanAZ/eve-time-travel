import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Effect, type Scope } from "effect";
import type { SpanStatus, TraceRecord, TraceToolCall } from "../extension/lib/contracts";

let counter = 0;

export interface CallSpec {
  readonly name: string;
  readonly input?: unknown;
  readonly output?: unknown;
  readonly error?: string;
  readonly status?: SpanStatus;
  readonly durationMs?: number;
  readonly turnId?: string;
  readonly bytesInContext?: number;
  readonly bytesSavedInVm?: number;
  readonly isCodeMode?: boolean;
}

/** Builds a fully-populated, self-consistent TraceRecord from a list of tool calls. */
export function makeTrace(
  overrides: Partial<TraceRecord> & { readonly calls?: readonly CallSpec[] } = {},
): TraceRecord {
  const { calls = [], ...rest } = overrides;
  counter += 1;
  const createdAt = rest.createdAt ?? new Date(Date.UTC(2026, 11, 1, 12, 0, counter)).toISOString();
  const start = Date.parse(createdAt);
  let cursor = start;
  let cumulative = 0;

  const toolCalls: TraceToolCall[] = calls.map((spec, stepIndex) => {
    const durationMs = spec.durationMs ?? 100;
    const status: SpanStatus = spec.status ?? (spec.error !== undefined ? "failed" : "completed");
    const call: TraceToolCall = {
      callId: `call-${counter}-${stepIndex}`,
      turnId: spec.turnId ?? "turn-1",
      stepIndex,
      name: spec.name,
      input: spec.input ?? {},
      ...(spec.output !== undefined ? { output: spec.output } : {}),
      ...(spec.error !== undefined ? { error: spec.error } : {}),
      status,
      startedAt: new Date(cursor).toISOString(),
      finishedAt: new Date(cursor + durationMs).toISOString(),
      durationMs,
      ...(spec.isCodeMode ? { isCodeMode: true } : {}),
      ...(spec.bytesInContext !== undefined ? { bytesInContext: spec.bytesInContext } : {}),
      ...(spec.bytesSavedInVm !== undefined ? { bytesSavedInVm: spec.bytesSavedInVm } : {}),
    };
    cursor += durationMs;
    return call;
  });

  const tokenSeries = toolCalls.map((call, stepIndex) => {
    const inputTokens = 100 * (stepIndex + 1);
    const outputTokens = 20;
    cumulative += inputTokens + outputTokens;
    return { stepIndex, label: call.name, inputTokens, outputTokens, cumulativeTokens: cumulative };
  });

  const totalTokensIn = tokenSeries.reduce((sum, p) => sum + p.inputTokens, 0);
  const totalTokensOut = tokenSeries.reduce((sum, p) => sum + p.outputTokens, 0);
  const totalDurationMs = cursor - start;

  return {
    sessionId: `session-${counter}`,
    title: `Trace ${counter}`,
    agentName: "showcase",
    model: "openai/gpt-6-luna-fast",
    status: "completed",
    createdAt,
    updatedAt: createdAt,
    totalTokensIn,
    totalTokensOut,
    totalDurationMs,
    codeModeSavedBytes: toolCalls.reduce((sum, c) => sum + (c.bytesSavedInVm ?? 0), 0),
    userPrompts: ["Check checkout-api"],
    assistantReplies: ["All good."],
    toolCalls,
    spans: toolCalls.map((call) => ({
      id: `span-${call.callId}`,
      turnId: call.turnId,
      stepIndex: call.stepIndex,
      kind: call.isCodeMode ? ("code-mode" as const) : ("tool" as const),
      label: call.name,
      status: call.status,
      startedAt: call.startedAt,
      finishedAt: call.finishedAt,
      durationMs: call.durationMs,
    })),
    tokenSeries,
    events: [],
    ...rest,
  };
}

/** A fresh temp directory per test plus a disposer, so stores never share state. */
export async function tempDir(prefix = "eve-time-travel-test-"): Promise<{
  readonly dir: string;
  readonly cleanup: () => Promise<void>;
}> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

/**
 * A fresh temp directory as a scoped resource: created on acquire, removed when the
 * test's scope closes (`it.effect` provides the scope), whether the test passed or not.
 */
export const tempDirScoped = (prefix = "eve-time-travel-test-"): Effect.Effect<string, never, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.promise(() => mkdtemp(path.join(tmpdir(), prefix))),
    (dir) => Effect.promise(() => rm(dir, { recursive: true, force: true })),
  );
