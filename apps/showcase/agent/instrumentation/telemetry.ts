import { defineInstrumentation } from "eve/instrumentation";

/**
 * Operation timings as one structured JSON log line per finished operation. Vercel Agent Runs
 * already records the full trace. These lines add a grep-able latency and token record to
 * runtime logs, and `eve-time-travel` can read the same numbers when it renders the step
 * timeline. Each start event stashes its clock in `ctx.state`, which eve scopes to that one
 * operation and keeps across approval waits, so the duration includes time parked on a person.
 */

interface Started {
  readonly startedAt: number;
  readonly name?: string;
  readonly kind?: string;
  readonly parent?: string;
  readonly model?: string;
}

function readStarted(value: unknown): Started | undefined {
  return typeof value === "object" && value !== null && "startedAt" in value
    ? (value as Started)
    : undefined;
}

function emit(record: Record<string, unknown>): void {
  console.log(JSON.stringify({ source: "showcase.telemetry", ...record }));
}

export default defineInstrumentation({
  // Timings are metadata. Never receive prompts, tool inputs, or tool outputs here.
  tracePolicy: () => ({ emit: true, recordInputs: false, recordOutputs: false }),
  events: {
    "turn.started"(event, ctx) {
      ctx.state.set({ startedAt: Date.now(), name: `turn ${event.sequence}` });
    },
    "turn.settled"(event, ctx) {
      const started = readStarted(ctx.state.get());
      emit({
        op: "turn",
        sessionId: event.sessionId,
        turnId: event.turnId,
        outcome: event.outcome,
        errorCode: event.errorCode,
        durationMs: started ? Date.now() - started.startedAt : undefined,
      });
    },

    "call.requested"(event, ctx) {
      ctx.state.set({
        startedAt: event.startedAtMs ?? Date.now(),
        name: event.toolName,
        kind: event.capability.kind,
        ...(event.ownerCallId === undefined ? {} : { parent: event.ownerCallId }),
      });
    },
    "call.settled"(event, ctx) {
      const started = readStarted(ctx.state.get());
      emit({
        op: "call",
        sessionId: event.scope.sessionId,
        turnId: event.scope.turnId,
        tool: started?.name,
        kind: started?.kind,
        // Nested Code Mode calls carry the `workflow` program call as their parent.
        parentCallId: started?.parent,
        outcome: event.outcome,
        errorCode: event.errorCode,
        // Request to settle, including approval waits; executeMs is the tool body alone.
        durationMs: started ? Date.now() - started.startedAt : undefined,
        executeMs: event.durationMs,
        taskId: event.taskId,
      });
    },

    "model.call.started"(event, ctx) {
      ctx.state.set({
        startedAt: Date.now(),
        model: `${event.model.provider}/${event.model.modelId}`,
      });
    },
    "model.call.settled"(event, ctx) {
      const started = readStarted(ctx.state.get());
      emit({
        op: "model.call",
        sessionId: event.scope.sessionId,
        turnId: event.scope.turnId,
        model: started?.model,
        outcome: event.outcome,
        durationMs: started ? Date.now() - started.startedAt : undefined,
        ...(event.outcome === "completed"
          ? {
              finishReason: event.finishReason,
              responseModelId: event.responseModelId,
              inputTokens: event.usage.inputTokens,
              outputTokens: event.usage.outputTokens,
              cacheReadTokens: event.usage.inputTokenDetails?.cacheReadTokens,
              costUsd: event.usage.costUsd,
            }
          : {}),
      });
    },
  },
});
