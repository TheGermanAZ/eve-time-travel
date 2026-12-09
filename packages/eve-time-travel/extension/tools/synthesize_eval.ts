import { defineTool } from "eve/tools";
import { z } from "zod";
import { generateEvalFromTrace } from "../lib/eval-codegen.js";
import { getTraceStore } from "../lib/runtime.js";

export default defineTool({
  description:
    "Generate an eve regression eval (*.eval.ts using defineEval) from a captured trace: every tool the run called is stubbed with its recorded outcomes, each user prompt becomes a turn, and the final reply is checked for facts grounded in tool outputs. A failed run yields an eval that passes only once the failure is fixed.",
  inputSchema: z.object({
    sessionId: z.string().min(1).describe("Trace to turn into an eval; use a fork's id to lock in a fix."),
  }),
  async execute({ sessionId }) {
    const trace = await getTraceStore().getTrace(sessionId);
    if (!trace) throw new Error(`No trace for session "${sessionId}".`);
    const result = generateEvalFromTrace(trace);
    return { ...result, suggestedPath: `evals/time-travel/${result.filename}` };
  },
});
