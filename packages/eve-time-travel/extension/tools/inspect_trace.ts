import { Effect, Schema } from "effect";
import { defineTool } from "eve/tools";
import { diagnoseTrace, summarizeTraceEffect } from "../lib/diagnose.js";
import { toEveSchema } from "../lib/effect-schema.js";
import { TraceNotFoundError } from "../lib/errors.js";
import { runTimeTravel } from "../lib/runtime.js";
import { TraceStoreService } from "../lib/store.js";
import { previewOf, safeStringify } from "../lib/trace-builder.js";

const InspectTraceInput = Schema.Struct({
  sessionId: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1)).annotate({ description: "Trace to inspect. Omit to list recent traces." }),
  ),
  stepIndex: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description: "Return the full input and output of this step.",
    }),
  ),
  limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))
    .annotate({ description: "How many traces to list when sessionId is omitted.", default: 15 })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(15))),
});

export default defineTool({
  description:
    "Inspect a captured agent trace from eve-time-travel: steps, tool inputs/results, token growth, forks, and findings (retry loops, tool errors, context spikes). Omit sessionId to list recent traces. Pass stepIndex to read one step's full input and output.",
  inputSchema: toEveSchema(InspectTraceInput),
  async execute({ sessionId, stepIndex, limit }) {
    return runTimeTravel(
      Effect.gen(function* () {
        const store = yield* TraceStoreService;
        if (!sessionId) {
          const traces = (yield* store.seedIfEmpty).slice(0, limit);
          return {
            storage: store.backend,
            traces: traces.map((t) => ({
              sessionId: t.sessionId,
              title: t.title,
              status: t.status,
              updatedAt: t.updatedAt,
              steps: t.toolCalls.length,
              totalTokens: t.totalTokensIn + t.totalTokensOut,
              isSample: t.isSample ?? false,
              forkOf: t.fork?.parentSessionId ?? null,
              topFinding: diagnoseTrace(t)[0]?.message ?? null,
            })),
          };
        }

        const trace = yield* store.getTrace(sessionId).pipe(
          Effect.catchTag("TraceNotFoundError", () =>
            Effect.fail(
              new TraceNotFoundError({
                sessionId,
                hint: "Call inspect_trace without a sessionId to list traces.",
              }),
            ),
          ),
        );

        if (stepIndex !== undefined) {
          const call = trace.toolCalls.find((c) => c.stepIndex === stepIndex);
          if (!call) {
            return yield* Effect.fail(
              new Error(`Trace "${sessionId}" has steps 0–${trace.toolCalls.length - 1}; there is no step ${stepIndex}.`),
            );
          }
          const full = safeStringify(call.output);
          return {
            sessionId,
            step: {
              ...call,
              // Bound what one step can put back into context.
              output: full.length > 20_000 ? previewOf(call, 20_000) : call.output,
            },
            tokens: trace.tokenSeries.find((p) => p.stepIndex === stepIndex) ?? null,
          };
        }

        const [summary, forks] = yield* Effect.all([summarizeTraceEffect(trace), store.listForks(sessionId)]);
        return {
          storage: store.backend,
          ...summary,
          forks: forks.map((f) => ({
            sessionId: f.sessionId,
            title: f.title,
            status: f.status,
            branchStepIndex: f.fork?.branchStepIndex ?? null,
          })),
        };
      }).pipe(Effect.withSpan("time-travel.tool.inspect_trace", { attributes: { sessionId: sessionId ?? "" } })),
    );
  },
});
