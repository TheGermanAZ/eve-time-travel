import { defineTool } from "eve/tools";
import { z } from "zod";
import { diagnoseTrace, summarizeTrace } from "../lib/diagnose.js";
import { getTraceStore } from "../lib/runtime.js";
import { previewOf, safeStringify } from "../lib/trace-builder.js";

export default defineTool({
  description:
    "Inspect a captured agent trace from eve-time-travel: steps, tool inputs/results, token growth, forks, and findings (retry loops, tool errors, context spikes). Omit sessionId to list recent traces. Pass stepIndex to read one step's full input and output.",
  inputSchema: z.object({
    sessionId: z.string().min(1).optional().describe("Trace to inspect. Omit to list recent traces."),
    stepIndex: z.number().int().min(0).optional().describe("Return the full input and output of this step."),
    limit: z.number().int().min(1).max(50).default(15).describe("How many traces to list when sessionId is omitted."),
  }),
  async execute({ sessionId, stepIndex, limit }) {
    const store = getTraceStore();
    if (!sessionId) {
      const traces = (await store.seedIfEmpty()).slice(0, limit);
      return {
        storage: store.backend(),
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

    const trace = await store.getTrace(sessionId);
    if (!trace) throw new Error(`No trace for session "${sessionId}". Call inspect_trace without a sessionId to list traces.`);

    if (stepIndex !== undefined) {
      const call = trace.toolCalls.find((c) => c.stepIndex === stepIndex);
      if (!call) throw new Error(`Trace "${sessionId}" has steps 0–${trace.toolCalls.length - 1}; there is no step ${stepIndex}.`);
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

    const forks = await store.listForks(sessionId);
    return {
      storage: store.backend(),
      ...summarizeTrace(trace),
      forks: forks.map((f) => ({
        sessionId: f.sessionId,
        title: f.title,
        status: f.status,
        branchStepIndex: f.fork?.branchStepIndex ?? null,
      })),
    };
  },
});
