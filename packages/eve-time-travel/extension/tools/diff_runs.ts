import { Effect, Option, Schema } from "effect";
import { defineTool } from "eve/tools";
import { diffTracesEffect } from "../lib/diff.js";
import { toEveSchema } from "../lib/effect-schema.js";
import { ForkError } from "../lib/errors.js";
import { runTimeTravel } from "../lib/runtime.js";
import { TraceStoreService } from "../lib/store.js";

const DiffRunsInput = Schema.Struct({
  baseSessionId: Schema.String.check(Schema.isMinLength(1)).annotate({ description: "The original run." }),
  forkSessionId: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1)).annotate({
      description: "The run to compare. Defaults to the latest fork of the base run.",
    }),
  ),
});

export default defineTool({
  description:
    "Diff two captured agent runs (usually a trace and its counterfactual fork): first divergent step, per-step identical/modified/added/removed, token and duration deltas, whether the outcome changed, and both final replies. Omit forkSessionId to compare against the trace's latest fork.",
  inputSchema: toEveSchema(DiffRunsInput),
  async execute({ baseSessionId, forkSessionId }) {
    return runTimeTravel(
      Effect.gen(function* () {
        const store = yield* TraceStoreService;
        const base = yield* store.getTrace(baseSessionId);
        const forkId =
          forkSessionId ??
          (yield* store.listForks(baseSessionId).pipe(
            Effect.map((forks) => Option.fromNullishOr(forks.at(-1)?.sessionId)),
            Effect.flatMap(
              Option.match({
                onSome: Effect.succeed,
                onNone: () =>
                  Effect.fail(
                    new ForkError({
                      parentSessionId: baseSessionId,
                      reason: `Session "${baseSessionId}" has no forks yet; pass forkSessionId explicitly.`,
                    }),
                  ),
              }),
            ),
          ));
        const fork = yield* store.getTrace(forkId);
        return yield* diffTracesEffect(base, fork);
      }).pipe(
        // Surface the bare reason, as before, rather than the generic "Fork of … failed" wrapper.
        Effect.mapError((error) => (error._tag === "ForkError" ? new Error(error.reason) : error)),
        Effect.withSpan("time-travel.tool.diff_runs", { attributes: { baseSessionId } }),
      ),
    );
  },
});
