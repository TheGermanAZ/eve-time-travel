import {
  calls,
  deliveries,
  reply,
  runs,
  session,
  turns,
  usage,
  waiting,
  type CallObservation,
  type SessionView,
} from "eve/events";
import type {
  SpanKind,
  SpanStatus,
  TraceEventEntry,
  TraceRecord,
  TraceSpan,
  TraceTokenPoint,
  TraceToolCall,
} from "./contracts.js";
import { jsonBytes, truncate } from "./trace-builder.js";

/** Events kept per trace; the oldest are dropped first. */
const MAX_EVENTS = 2_000;

export interface ViewTraceMeta {
  readonly sessionId: string;
  readonly agentName: string;
  readonly now: Date;
}

/**
 * Projects a session snapshot into a {@link TraceRecord} with eve's selectors,
 * merged over the previously stored trace. Runtime snapshots can drop old closed
 * rows, so anything the stored trace already has and the view no longer holds is
 * kept rather than lost.
 */
export function traceFromView(
  view: SessionView,
  previous: TraceRecord | null,
  meta: ViewTraceMeta,
  event?: Omit<TraceEventEntry, "line"> & { readonly line?: number },
): TraceRecord {
  const sessionId = meta.sessionId;
  const nowIso = meta.now.toISOString();
  const observed = calls(view).filter((c) => c.kind !== "control");
  const parentIds = new Set(observed.map((c) => c.parentCallId).filter((id): id is string => Boolean(id)));

  // Merge observed calls over stored ones by callId, then order by start time.
  const byId = new Map<string, Omit<TraceToolCall, "stepIndex">>();
  for (const call of previous?.toolCalls ?? []) byId.set(call.callId, call);
  for (const obs of observed) byId.set(obs.callId, toolCallFrom(obs, parentIds.has(obs.callId)));
  const toolCalls: TraceToolCall[] = [...byId.values()]
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
    .map((call, stepIndex) => ({ ...call, stepIndex }));

  const observedRuns = runs(view);
  const runOfCall = new Map(observed.map((c) => [c.callId, c.runId]));

  // One token point per step: the model run that requested the call, counted once.
  const tokenSeries: TraceTokenPoint[] = [];
  const countedRuns = new Set<string>();
  let cumulative = 0;
  const pushPoint = (stepIndex: number, label: string, inputTokens: number, outputTokens: number) => {
    cumulative += inputTokens + outputTokens;
    tokenSeries.push({ stepIndex, label, inputTokens, outputTokens, cumulativeTokens: cumulative });
  };
  for (const call of toolCalls) {
    const runId = runOfCall.get(call.callId);
    const run = runId && !countedRuns.has(runId) ? observedRuns.find((r) => r.runId === runId) : undefined;
    if (run && runId) countedRuns.add(runId);
    const previousPoint = previous?.tokenSeries.find((p) => p.label === call.name && p.stepIndex === call.stepIndex);
    pushPoint(
      call.stepIndex,
      call.name,
      run?.usage?.inputTokens ?? previousPoint?.inputTokens ?? 0,
      run?.usage?.outputTokens ?? previousPoint?.outputTokens ?? 0,
    );
  }
  observedRuns
    .filter((r) => !countedRuns.has(r.runId) && r.usage)
    .forEach((r, i) => pushPoint(toolCalls.length + i, "reply", r.usage!.inputTokens, r.usage!.outputTokens));

  const turnList = turns(view);
  const sessionObs = session(view);
  const userPrompts = longer(
    previous?.userPrompts ?? [],
    deliveries(view)
      .map((d) => (d.parts ?? []).flatMap((p) => (p.kind === "text" ? [p.text] : [])).join("\n").trim())
      .filter(Boolean),
  );
  const assistantReplies = longer(
    previous?.assistantReplies ?? [],
    turnList
      .map((t) =>
        reply(view, t.turnId)
          .map((part) => (typeof part.value === "string" ? part.value : (part.fallbackText ?? "")))
          .join("")
          .trim(),
      )
      .filter(Boolean),
  );

  const lastTurn = turnList.at(-1);
  const status: SpanStatus =
    sessionObs.status === "ended"
      ? sessionObs.outcome === "failed"
        ? "failed"
        : "completed"
      : lastTurn?.status === "running"
        ? waiting(view, lastTurn.turnId)?.on === "interaction"
          ? "paused"
          : "running"
        : lastTurn?.outcome === "failed"
          ? "failed"
          : lastTurn?.outcome === "cancelled"
            ? "cancelled"
            : lastTurn?.outcome === "completed"
              ? "completed"
              : (previous?.status ?? "running");

  const createdAt = previous?.createdAt ?? sessionObs.startedAt ?? nowIso;
  const model = [...observedRuns].reverse().find((r) => r.modelId)?.modelId ?? previous?.model ?? "unknown";
  const totals = usage(view).total;
  const seriesIn = tokenSeries.reduce((s, p) => s + p.inputTokens, 0);
  const seriesOut = tokenSeries.reduce((s, p) => s + p.outputTokens, 0);

  const title = titleOf(previous?.title, userPrompts[0], sessionId);
  const spans = buildSpans(sessionId, title, view, toolCalls, observed, status, createdAt, nowIso);

  const events = [...(previous?.events ?? [])];
  if (event) {
    const line = event.line ?? (events.at(-1)?.line ?? -1) + 1;
    if (!events.some((e) => e.line === line && e.type === event.type)) events.push({ ...event, line });
  }

  const endedAt = sessionObs.endedAt ?? lastTurn?.endedAt ?? nowIso;
  return {
    sessionId,
    title,
    agentName: previous?.agentName ?? meta.agentName,
    model,
    status,
    createdAt,
    updatedAt: nowIso,
    totalTokensIn: Math.max(totals.inputTokens, seriesIn, previous?.totalTokensIn ?? 0),
    totalTokensOut: Math.max(totals.outputTokens, seriesOut, previous?.totalTokensOut ?? 0),
    totalDurationMs: Math.max(0, Date.parse(endedAt) - Date.parse(createdAt)) || (previous?.totalDurationMs ?? 0),
    codeModeSavedBytes: toolCalls.reduce((s, c) => s + (c.bytesSavedInVm ?? 0), 0),
    ...(previous?.isSample ? { isSample: true } : {}),
    ...(previous?.scenarioTag ? { scenarioTag: previous.scenarioTag } : {}),
    ...(previous?.fork ? { fork: previous.fork } : {}),
    userPrompts,
    assistantReplies,
    toolCalls,
    spans,
    tokenSeries,
    events: events.slice(-MAX_EVENTS),
  };
}

function toolCallFrom(obs: CallObservation, isProgram: boolean): Omit<TraceToolCall, "stepIndex"> {
  const nested = obs.parentCallId !== undefined;
  const output = obs.output !== undefined ? obs.output : obs.outputRef ? { $ref: obs.outputRef.preview ?? "[withheld]" } : undefined;
  const input = obs.input !== undefined ? obs.input : obs.inputRef ? { $ref: obs.inputRef.preview ?? "[withheld]" } : {};
  const bytes = obs.outputRef?.size ?? jsonBytes(output);
  const error = obs.error ? `${obs.error.name ?? obs.error.code}: ${obs.error.message}` : undefined;
  const startedAt = obs.startedAt ?? new Date().toISOString();
  return {
    callId: obs.callId,
    turnId: obs.turnId ?? "unknown",
    name: obs.name,
    input,
    ...(output !== undefined ? { output } : {}),
    ...(error !== undefined ? { error } : {}),
    status: statusOf(obs),
    startedAt,
    ...(obs.endedAt ? { finishedAt: obs.endedAt, durationMs: Math.max(0, Date.parse(obs.endedAt) - Date.parse(startedAt)) } : {}),
    ...(nested || isProgram ? { isCodeMode: true } : {}),
    ...(obs.kind === "agent" ? { isSubagent: true } : {}),
    // A call inside a code-mode program returns into the VM, not the model's context.
    bytesInContext: nested ? 0 : bytes,
    ...(nested ? { bytesSavedInVm: bytes } : {}),
  };
}

function statusOf(obs: CallObservation): SpanStatus {
  switch (obs.state) {
    case "completed":
      return "completed";
    case "failed":
    case "rejected":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "approval":
    case "blocked":
      return "paused";
    default:
      return "running";
  }
}

function buildSpans(
  sessionId: string,
  title: string,
  view: SessionView,
  toolCalls: readonly TraceToolCall[],
  observed: readonly CallObservation[],
  status: SpanStatus,
  createdAt: string,
  nowIso: string,
): TraceSpan[] {
  const stepOf = new Map(toolCalls.map((c) => [c.callId, c.stepIndex]));
  const firstStepOfTurn = (turnId: string) => toolCalls.find((c) => c.turnId === turnId)?.stepIndex ?? toolCalls.length;
  const sessionSpanId = `${sessionId}:session`;
  const turnSpanId = (turnId: string) => `${sessionId}:turn:${turnId}`;
  const spans: TraceSpan[] = [
    {
      id: sessionSpanId,
      stepIndex: 0,
      kind: "session",
      label: title || `Session ${sessionId}`,
      status,
      startedAt: createdAt,
      ...(status === "running" ? {} : { finishedAt: nowIso, durationMs: Math.max(0, Date.parse(nowIso) - Date.parse(createdAt)) }),
    },
  ];

  for (const t of turns(view)) {
    spans.push({
      id: turnSpanId(t.turnId),
      parentId: sessionSpanId,
      turnId: t.turnId,
      stepIndex: firstStepOfTurn(t.turnId),
      kind: "turn",
      label: `Turn ${t.turnId}`,
      status: t.status === "running" ? "running" : t.outcome === "failed" ? "failed" : t.outcome === "cancelled" ? "cancelled" : "completed",
      startedAt: t.startedAt ?? createdAt,
      ...timing(t.startedAt, t.endedAt),
    });
  }

  const callsOfRun = new Map<string, number>();
  for (const obs of observed) {
    if (obs.runId && !callsOfRun.has(obs.runId)) callsOfRun.set(obs.runId, stepOf.get(obs.callId) ?? 0);
  }
  for (const run of runs(view)) {
    spans.push({
      id: `${sessionId}:model:${run.runId}`,
      ...(run.turnId ? { parentId: turnSpanId(run.turnId), turnId: run.turnId } : { parentId: sessionSpanId }),
      stepIndex: callsOfRun.get(run.runId) ?? toolCalls.length,
      kind: "model",
      label: run.modelId ? `model ${run.modelId}` : "model",
      status: run.status !== "settled" ? "running" : run.outcome === "completed" ? "completed" : run.outcome === "failed" ? "failed" : "cancelled",
      startedAt: run.startedAt ?? createdAt,
      ...timing(run.startedAt, run.endedAt),
      ...(run.modelId ? { model: run.modelId } : {}),
      ...(run.usage ? { tokensIn: run.usage.inputTokens, tokensOut: run.usage.outputTokens } : {}),
      meta: { runId: run.runId, ...(run.finishReason ? { finishReason: run.finishReason } : {}) },
    });
  }

  const observedById = new Map(observed.map((o) => [o.callId, o]));
  for (const call of toolCalls) {
    const obs = observedById.get(call.callId);
    const kind: SpanKind = call.isSubagent
      ? "subagent"
      : call.isCodeMode
        ? "code-mode"
        : call.status === "paused"
          ? "approval"
          : obs?.name === "workflow"
            ? "workflow"
            : "tool";
    spans.push({
      id: `${sessionId}:tool:${call.callId}`,
      parentId: obs?.parentCallId ? `${sessionId}:tool:${obs.parentCallId}` : call.turnId !== "unknown" ? turnSpanId(call.turnId) : sessionSpanId,
      turnId: call.turnId,
      stepIndex: call.stepIndex,
      kind,
      label: obs?.label ?? call.name,
      status: call.status,
      startedAt: call.startedAt,
      ...(call.finishedAt ? { finishedAt: call.finishedAt } : {}),
      ...(call.durationMs !== undefined ? { durationMs: call.durationMs } : {}),
      meta: {
        callId: call.callId,
        ...(call.bytesInContext !== undefined ? { bytesInContext: call.bytesInContext } : {}),
        ...(call.error ? { error: call.error } : {}),
        ...(obs?.usage ? { usage: obs.usage } : {}),
      },
    });
  }
  return spans;
}

function timing(startedAt?: string, endedAt?: string): { finishedAt?: string; durationMs?: number } {
  if (!startedAt || !endedAt) return {};
  return { finishedAt: endedAt, durationMs: Math.max(0, Date.parse(endedAt) - Date.parse(startedAt)) };
}

/**
 * A trace is titled by its first prompt. The first capture (`session.started`) runs before any
 * message arrives, so its placeholder title gives way once a prompt is known; any other stored
 * title, such as a fork's, is kept.
 */
function titleOf(previous: string | undefined, firstPrompt: string | undefined, sessionId: string): string {
  const placeholder = `Session ${sessionId}`;
  if (previous !== undefined && previous !== placeholder) return previous;
  return firstPrompt ? truncate(firstPrompt.replace(/\s+/g, " "), 80) : placeholder;
}

function longer(previous: readonly string[], current: readonly string[]): string[] {
  return [...(current.length >= previous.length ? current : previous)];
}
