import type {
  SpanStatus,
  TraceEventEntry,
  TraceForkLineage,
  TraceRecord,
  TraceSpan,
  TraceTokenPoint,
  TraceToolCall,
} from "./contracts.js";

/** Rough token estimate used for simulated steps: ~4 bytes of JSON per token. */
export function estimateTokens(bytes: number): number {
  return Math.max(0, Math.ceil(bytes / 4));
}

/** UTF-8 byte length of a value as it would enter model context. */
export function jsonBytes(value: unknown): number {
  if (value === undefined) return 0;
  const text = typeof value === "string" ? value : safeStringify(value);
  return Buffer.byteLength(text, "utf8");
}

export function safeStringify(value: unknown, space?: number): string {
  try {
    const seen = new WeakSet<object>();
    return (
      JSON.stringify(
        value,
        (_key, v: unknown) => {
          if (typeof v === "bigint") return v.toString();
          if (typeof v === "object" && v !== null) {
            if (seen.has(v)) return "[Circular]";
            seen.add(v);
          }
          return v;
        },
        space,
      ) ?? "undefined"
    );
  } catch {
    return String(value);
  }
}

/** One-line preview of a tool's output or error, capped at `max` characters. */
export function previewOf(call: Pick<TraceToolCall, "output" | "error"> | undefined, max = 160): string | undefined {
  if (!call) return undefined;
  const text = call.error !== undefined ? `error: ${call.error}` : call.output === undefined ? "" : safeStringify(call.output);
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/** A tool step as authored for a sample or produced by the fork simulator. */
export interface StepInput {
  readonly callId?: string;
  readonly turnId?: string;
  readonly name: string;
  readonly input: unknown;
  readonly output?: unknown;
  readonly error?: string;
  readonly status?: SpanStatus;
  readonly startedAt?: string;
  readonly durationMs?: number;
  /** Tokens of the model run that requested this call. Estimated when omitted. */
  readonly tokensIn?: number;
  readonly tokensOut?: number;
  readonly isCodeMode?: boolean;
  readonly isSubagent?: boolean;
  readonly bytesInContext?: number;
  readonly bytesSavedInVm?: number;
  /** Marks steps the fork simulator produced rather than observed. */
  readonly simulated?: boolean;
}

export interface TraceDraft {
  readonly sessionId: string;
  readonly title: string;
  readonly agentName: string;
  readonly model: string;
  readonly createdAt: string;
  readonly userPrompts: readonly string[];
  readonly assistantReplies: readonly string[];
  readonly steps: readonly StepInput[];
  readonly status?: SpanStatus;
  readonly isSample?: boolean;
  readonly scenarioTag?: string;
  readonly fork?: TraceForkLineage;
  /** Tokens of the system prompt and tool schemas, the context floor. */
  readonly systemTokens?: number;
}

const DEFAULT_TURN_ID = "turn_1";

/**
 * Turns a step script into a complete {@link TraceRecord}: tool calls with
 * timings, model/tool/turn/session spans, a cumulative token series that grows
 * with everything each tool result adds to context, and a stream-like event log.
 */
export function buildTrace(draft: TraceDraft): TraceRecord {
  const start = Date.parse(draft.createdAt);
  const systemTokens = draft.systemTokens ?? 1_400;
  const promptTokens = draft.userPrompts.reduce((sum, p) => sum + estimateTokens(jsonBytes(p)), 0);

  let cursor = start;
  let context = systemTokens + promptTokens;
  let cumulative = 0;

  const toolCalls: TraceToolCall[] = [];
  const tokenSeries: TraceTokenPoint[] = [];
  const spans: TraceSpan[] = [];
  const events: TraceEventEntry[] = [];
  const sessionSpanId = `${draft.sessionId}:session`;
  const turnIds = new Set<string>();

  const pushEvent = (type: string, at: number, summary: string, payload?: Record<string, unknown>) => {
    events.push({ line: events.length, type, timestamp: iso(at), summary, ...(payload ? { payload } : {}) });
  };

  pushEvent("session.started", start, `Session ${draft.sessionId} started`);

  draft.steps.forEach((step, stepIndex) => {
    const turnId = step.turnId ?? DEFAULT_TURN_ID;
    if (!turnIds.has(turnId)) {
      turnIds.add(turnId);
      pushEvent("turn.started", cursor, `Turn ${turnId} started`, { turnId });
    }
    const tokensIn = step.tokensIn ?? context;
    const tokensOut = step.tokensOut ?? 48 + estimateTokens(jsonBytes(step.input));
    const modelMs = 350 + Math.round(tokensIn / 180);
    const modelStart = step.startedAt ? Date.parse(step.startedAt) - modelMs : cursor;
    const callStart = modelStart + modelMs;
    const durationMs = step.durationMs ?? 400;
    const callEnd = callStart + durationMs;
    const status: SpanStatus = step.status ?? (step.error !== undefined ? "failed" : "completed");
    const callId = step.callId ?? `call_${String(stepIndex + 1).padStart(3, "0")}`;
    const bytesInContext = step.bytesInContext ?? jsonBytes(step.error ?? step.output);

    const call: TraceToolCall = {
      callId,
      turnId,
      stepIndex,
      name: step.name,
      input: step.input,
      ...(step.output !== undefined ? { output: step.output } : {}),
      ...(step.error !== undefined ? { error: step.error } : {}),
      status,
      startedAt: iso(callStart),
      finishedAt: iso(callEnd),
      durationMs,
      ...(step.isCodeMode ? { isCodeMode: true } : {}),
      ...(step.isSubagent ? { isSubagent: true } : {}),
      bytesInContext,
      ...(step.bytesSavedInVm ? { bytesSavedInVm: step.bytesSavedInVm } : {}),
    };
    toolCalls.push(call);

    cumulative += tokensIn + tokensOut;
    tokenSeries.push({ stepIndex, label: step.name, inputTokens: tokensIn, outputTokens: tokensOut, cumulativeTokens: cumulative });

    const turnSpanId = `${draft.sessionId}:turn:${turnId}`;
    spans.push({
      id: `${draft.sessionId}:model:${stepIndex}`,
      parentId: turnSpanId,
      turnId,
      stepIndex,
      kind: "model",
      label: `model → ${step.name}`,
      status: "completed",
      startedAt: iso(modelStart),
      finishedAt: iso(callStart),
      durationMs: modelMs,
      model: draft.model,
      tokensIn,
      tokensOut,
      ...(step.simulated ? { meta: { simulated: true } } : {}),
    });
    spans.push({
      id: `${draft.sessionId}:tool:${callId}`,
      parentId: turnSpanId,
      turnId,
      stepIndex,
      kind: step.isSubagent ? "subagent" : step.isCodeMode ? "code-mode" : "tool",
      label: step.name,
      status,
      startedAt: iso(callStart),
      finishedAt: iso(callEnd),
      durationMs,
      meta: {
        callId,
        bytesInContext,
        ...(step.error !== undefined ? { error: step.error } : {}),
        ...(step.simulated ? { simulated: true } : {}),
      },
    });

    pushEvent("call.requested", callStart, `${step.name} requested`, { callId, name: step.name, input: step.input });
    pushEvent(
      "call.settled",
      callEnd,
      status === "failed" ? `${step.name} failed: ${step.error ?? "error"}` : `${step.name} ${status}`,
      { callId, outcome: status, ...(step.error !== undefined ? { error: step.error } : {}) },
    );

    context = tokensIn + tokensOut + estimateTokens(bytesInContext);
    cursor = callEnd;
  });

  const lastStep = toolCalls.at(-1);
  const status: SpanStatus = draft.status ?? (lastStep?.status === "failed" ? "failed" : "completed");
  const finalTurnId = lastStep?.turnId ?? DEFAULT_TURN_ID;
  if (!turnIds.has(finalTurnId)) {
    turnIds.add(finalTurnId);
    pushEvent("turn.started", cursor, `Turn ${finalTurnId} started`, { turnId: finalTurnId });
  }

  const reply = draft.assistantReplies.at(-1) ?? "";
  if (status === "failed") {
    if (reply) pushEvent("content.completed", cursor, truncate(reply, 120), { phase: "reply", kind: "text" });
  } else {
    const tokensIn = context;
    const tokensOut = 8 + estimateTokens(jsonBytes(reply));
    const replyMs = 350 + Math.round(tokensIn / 180) + tokensOut * 12;
    cumulative += tokensIn + tokensOut;
    tokenSeries.push({ stepIndex: toolCalls.length, label: "reply", inputTokens: tokensIn, outputTokens: tokensOut, cumulativeTokens: cumulative });
    spans.push({
      id: `${draft.sessionId}:model:${toolCalls.length}`,
      parentId: `${draft.sessionId}:turn:${finalTurnId}`,
      turnId: finalTurnId,
      stepIndex: toolCalls.length,
      kind: "model",
      label: "model → reply",
      status: "completed",
      startedAt: iso(cursor),
      finishedAt: iso(cursor + replyMs),
      durationMs: replyMs,
      model: draft.model,
      tokensIn,
      tokensOut,
    });
    cursor += replyMs;
    if (reply) pushEvent("content.completed", cursor, truncate(reply, 120), { phase: "reply", kind: "text" });
  }

  const end = cursor;
  for (const turnId of turnIds) {
    const turnSpans = spans.filter((s) => s.turnId === turnId);
    const turnStart = Math.min(...turnSpans.map((s) => Date.parse(s.startedAt)), end);
    spans.push({
      id: `${draft.sessionId}:turn:${turnId}`,
      parentId: sessionSpanId,
      turnId,
      stepIndex: turnSpans[0]?.stepIndex ?? 0,
      kind: "turn",
      label: `Turn ${turnId}`,
      status,
      startedAt: iso(turnStart),
      finishedAt: iso(end),
      durationMs: end - turnStart,
    });
    pushEvent("turn.settled", end, `Turn ${turnId} ${status === "failed" ? "failed" : "completed"}`, {
      turnId,
      outcome: status === "failed" ? "failed" : "completed",
    });
  }
  if (status === "failed") pushEvent("session.ended", end, "Session ended after a failed turn", { outcome: "failed" });

  spans.unshift({
    id: sessionSpanId,
    stepIndex: 0,
    kind: "session",
    label: draft.title,
    status,
    startedAt: iso(start),
    finishedAt: iso(end),
    durationMs: end - start,
    model: draft.model,
  });

  const totalTokensIn = tokenSeries.reduce((sum, p) => sum + p.inputTokens, 0);
  const totalTokensOut = tokenSeries.reduce((sum, p) => sum + p.outputTokens, 0);

  return {
    sessionId: draft.sessionId,
    title: draft.title,
    agentName: draft.agentName,
    model: draft.model,
    status,
    createdAt: draft.createdAt,
    updatedAt: iso(end),
    totalTokensIn,
    totalTokensOut,
    totalDurationMs: end - start,
    codeModeSavedBytes: toolCalls.reduce((sum, c) => sum + (c.bytesSavedInVm ?? 0), 0),
    ...(draft.isSample ? { isSample: true } : {}),
    ...(draft.scenarioTag ? { scenarioTag: draft.scenarioTag } : {}),
    ...(draft.fork ? { fork: draft.fork } : {}),
    userPrompts: [...draft.userPrompts],
    assistantReplies: [...draft.assistantReplies],
    toolCalls,
    spans,
    tokenSeries,
    events,
  };
}

/** Converts a recorded tool call back into a step, keeping its observed tokens and timing. */
export function stepFromCall(call: TraceToolCall, tokens?: TraceTokenPoint): StepInput {
  return {
    callId: call.callId,
    turnId: call.turnId,
    name: call.name,
    input: call.input,
    ...(call.output !== undefined ? { output: call.output } : {}),
    ...(call.error !== undefined ? { error: call.error } : {}),
    status: call.status,
    startedAt: call.startedAt,
    ...(call.durationMs !== undefined ? { durationMs: call.durationMs } : {}),
    ...(tokens ? { tokensIn: tokens.inputTokens, tokensOut: tokens.outputTokens } : {}),
    ...(call.isCodeMode ? { isCodeMode: true } : {}),
    ...(call.isSubagent ? { isSubagent: true } : {}),
    ...(call.bytesInContext !== undefined ? { bytesInContext: call.bytesInContext } : {}),
    ...(call.bytesSavedInVm !== undefined ? { bytesSavedInVm: call.bytesSavedInVm } : {}),
  };
}

export function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
