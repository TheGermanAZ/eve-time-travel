import { Cause, Effect, Option } from "effect";
import { defineHook } from "eve/hooks";
import { call, type SessionView } from "eve/events";
import { runTimeTravel, SessionLockService } from "../lib/runtime.js";
import { TraceStoreService } from "../lib/store.js";
import { traceFromView } from "../lib/view-trace.js";

interface CaptureContext {
  readonly session: { readonly id: string };
  readonly agent: { readonly name: string };
  readonly view: SessionView;
  readonly now: Date;
  readonly position: { readonly line: number; readonly index: number };
}

/**
 * Persists a redacted trace of every session as its events are recorded.
 * Each handler projects `ctx.view` with eve's selectors, merges it over the
 * stored trace, and appends one entry to the trace's event log. Capture is
 * best effort: a storage failure is logged and never fails the agent's turn.
 */
async function capture(
  ctx: CaptureContext,
  type: string,
  summary: string,
  payload?: Record<string, unknown>,
): Promise<void> {
  const program = Effect.gen(function* () {
    const store = yield* TraceStoreService;
    const locks = yield* SessionLockService;
    yield* locks.withSessionLock(
      ctx.session.id,
      Effect.gen(function* () {
        const previous = Option.getOrNull(yield* store.findTrace(ctx.session.id));
        const trace = traceFromView(
          ctx.view,
          previous,
          { sessionId: ctx.session.id, agentName: ctx.agent.name, now: ctx.now },
          {
            // Positions are (line, index); fold them into one increasing number for ordering.
            line: ctx.position.line * 1_000 + ctx.position.index,
            type,
            timestamp: ctx.now.toISOString(),
            summary,
            ...(payload ? { payload } : {}),
          },
        );
        yield* store.saveTrace(trace);
      }),
    );
  }).pipe(
    Effect.withSpan("time-travel.capture", { attributes: { sessionId: ctx.session.id, event: type } }),
    // Capture is best effort: any failure, typed or not, is logged and never fails the agent's turn.
    Effect.catchCause((cause) =>
      Effect.sync(() =>
        console.warn(`[eve-time-travel] failed to capture ${type} for session ${ctx.session.id}`, Cause.squash(cause)),
      ),
    ),
  );
  try {
    await runTimeTravel(program);
  } catch (error) {
    // Only reachable if the runtime itself can't be built (for example, the mount isn't bound yet).
    console.warn(`[eve-time-travel] failed to capture ${type} for session ${ctx.session.id}`, error);
  }
}

export default defineHook({
  events: {
    async "session.started"(event, ctx) {
      await capture(ctx, event.type, "Session started", {
        ...(event.data.parent ? { parent: event.data.parent } : {}),
        ...(event.data.runtime ? { eveVersion: event.data.runtime.eveVersion } : {}),
      });
    },
    async "turn.started"(event, ctx) {
      await capture(ctx, event.type, `Turn ${event.data.turnId} started`, {
        turnId: event.data.turnId,
        follows: event.data.follows,
      });
    },
    async "call.requested"(event, ctx) {
      const { callId, capability } = event.data;
      await capture(ctx, event.type, `${capability.name} requested`, {
        callId,
        name: capability.name,
        kind: capability.kind,
        ...(event.data.inputError ? { inputError: event.data.inputError.message } : {}),
      });
    },
    async "call.settled"(event, ctx) {
      const { callId, outcome, error } = event.data;
      // The event carries ids; the view resolves the call's name, input, and output.
      const name = call(ctx.view, callId)?.name ?? event.data.label ?? callId;
      await capture(ctx, event.type, error ? `${name} ${outcome}: ${error.message}` : `${name} ${outcome}`, {
        callId,
        outcome,
        ...(error ? { error: `${error.code}: ${error.message}` } : {}),
        ...(event.data.reason ? { reason: event.data.reason } : {}),
      });
    },
    async "content.completed"(event, ctx) {
      const { partId, kind, phase, value } = event.data;
      const text = typeof value === "string" ? value : "";
      await capture(ctx, event.type, text ? text.slice(0, 120) : `${phase} ${kind} part`, {
        partId,
        kind,
        phase,
        length: text.length,
      });
    },
    async "turn.paused"(event, ctx) {
      const { turnId, awaiting } = event.data;
      await capture(ctx, event.type, `Turn ${turnId} waiting on ${awaiting.length} answer${awaiting.length === 1 ? "" : "s"}`, {
        turnId,
        awaiting: awaiting.map((item) => item.interactionId),
      });
    },
    async "turn.settled"(event, ctx) {
      const { turnId, outcome, error } = event.data;
      await capture(ctx, event.type, `Turn ${turnId} ${outcome}`, {
        turnId,
        outcome,
        ...(error ? { error: `${error.code}: ${error.message}` } : {}),
      });
    },
    async "session.ended"(event, ctx) {
      const { outcome, error } = event.data;
      await capture(ctx, event.type, `Session ended (${outcome})`, {
        outcome,
        ...(error ? { error: `${error.code}: ${error.message}` } : {}),
      });
    },
  },
});
