import type { SpanStatus, TraceRecord, TraceToolCall, TrajectoryDiff } from "eve-time-travel/contracts";

export interface CallSpec {
  readonly name: string;
  readonly output?: unknown;
  readonly error?: string;
  readonly status?: SpanStatus;
  readonly durationMs?: number;
}

/** A self-consistent TraceRecord: one tool call (and one span) per step, 100ms apart. */
export function makeTrace(overrides: Partial<TraceRecord> & { readonly calls?: readonly CallSpec[] } = {}): TraceRecord {
  const { calls = [], ...rest } = overrides;
  const createdAt = "2026-12-01T12:00:00.000Z";
  let cursor = Date.parse(createdAt);
  let cumulative = 0;
  const toolCalls: TraceToolCall[] = calls.map((spec, stepIndex) => {
    const durationMs = spec.durationMs ?? 100;
    const call: TraceToolCall = {
      callId: `call-${stepIndex}`,
      turnId: "turn-1",
      stepIndex,
      name: spec.name,
      input: {},
      ...(spec.output !== undefined ? { output: spec.output } : {}),
      ...(spec.error !== undefined ? { error: spec.error } : {}),
      status: spec.status ?? (spec.error !== undefined ? "failed" : "completed"),
      startedAt: new Date(cursor).toISOString(),
      finishedAt: new Date(cursor + durationMs).toISOString(),
      durationMs,
    };
    cursor += durationMs;
    return call;
  });
  const tokenSeries = toolCalls.map((call, stepIndex) => {
    const inputTokens = 1000 * (stepIndex + 1);
    cumulative += inputTokens + 100;
    return { stepIndex, label: call.name, inputTokens, outputTokens: 100, cumulativeTokens: cumulative };
  });
  return {
    sessionId: "session-base",
    title: "Checkout health",
    agentName: "showcase",
    model: "openai/gpt-6-luna",
    status: "completed",
    createdAt,
    updatedAt: createdAt,
    totalTokensIn: tokenSeries.reduce((sum, point) => sum + point.inputTokens, 0),
    totalTokensOut: tokenSeries.reduce((sum, point) => sum + point.outputTokens, 0),
    totalDurationMs: cursor - Date.parse(createdAt),
    codeModeSavedBytes: 0,
    userPrompts: ["Check checkout-api"],
    assistantReplies: ["All good."],
    toolCalls,
    spans: toolCalls.map((call) => ({
      id: `span-${call.callId}`,
      turnId: call.turnId,
      stepIndex: call.stepIndex,
      kind: "tool" as const,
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

export function makeDiff(overrides: Partial<TrajectoryDiff> = {}): TrajectoryDiff {
  return {
    baseSessionId: "session-base",
    forkSessionId: "session-fork",
    firstDivergentStep: 1,
    tokenDelta: -1200,
    durationDeltaMs: -80,
    outcomeChanged: true,
    baseStatus: "failed",
    forkStatus: "completed",
    steps: [
      { stepIndex: 0, status: "identical", tokenDelta: 0, durationDeltaMs: 0, summary: "same telemetry call", baseTool: "fetch_service_telemetry", forkTool: "fetch_service_telemetry" },
      {
        stepIndex: 1,
        status: "modified",
        baseTool: "query_error_logs",
        forkTool: "query_error_logs",
        baseOutputPreview: "503 upstream",
        forkOutputPreview: "cached snapshot",
        tokenDelta: -1200,
        durationDeltaMs: -80,
        summary: "override replaced the 503",
      },
    ],
    replyDiff: { baseReply: "It failed.", forkReply: "It recovered." },
    ...overrides,
  };
}
