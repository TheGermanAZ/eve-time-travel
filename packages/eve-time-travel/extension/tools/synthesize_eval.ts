import { Effect, Schema } from "effect";
import { defineTool } from "eve/tools";
import { toEveSchema } from "../lib/effect-schema.js";
import { generateEvalEffect } from "../lib/eval-codegen.js";
import { runTimeTravel } from "../lib/runtime.js";
import { TraceStoreService } from "../lib/store.js";

const SynthesizeEvalInput = Schema.Struct({
  sessionId: Schema.String.check(Schema.isMinLength(1)).annotate({
    description: "Trace to turn into an eval; use a fork's id to lock in a fix.",
  }),
});

export default defineTool({
  description:
    "Generate an eve regression eval (*.eval.ts using defineEval) from a captured trace: every tool the run called is stubbed with its recorded outcomes, each user prompt becomes a turn, and the final reply is checked for facts grounded in tool outputs. A failed run yields an eval that passes only once the failure is fixed.",
  inputSchema: toEveSchema(SynthesizeEvalInput),
  async execute({ sessionId }) {
    return runTimeTravel(
      TraceStoreService.use((store) => store.getTrace(sessionId)).pipe(
        Effect.flatMap(generateEvalEffect),
        Effect.map((result) => ({ ...result, suggestedPath: `evals/time-travel/${result.filename}` })),
        Effect.withSpan("time-travel.tool.synthesize_eval", { attributes: { sessionId } }),
      ),
    );
  },
});
