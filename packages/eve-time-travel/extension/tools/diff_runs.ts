import { defineTool } from "eve/tools";
import { z } from "zod";
import { diffTraces } from "../lib/diff.js";
import { getTraceStore } from "../lib/runtime.js";

export default defineTool({
  description:
    "Diff two captured agent runs (usually a trace and its counterfactual fork): first divergent step, per-step identical/modified/added/removed, token and duration deltas, whether the outcome changed, and both final replies. Omit forkSessionId to compare against the trace's latest fork.",
  inputSchema: z.object({
    baseSessionId: z.string().min(1).describe("The original run."),
    forkSessionId: z.string().min(1).optional().describe("The run to compare. Defaults to the latest fork of the base run."),
  }),
  async execute({ baseSessionId, forkSessionId }) {
    const store = getTraceStore();
    const base = await store.getTrace(baseSessionId);
    if (!base) throw new Error(`No trace for session "${baseSessionId}".`);
    const forkId = forkSessionId ?? (await store.listForks(baseSessionId)).at(-1)?.sessionId;
    if (!forkId) throw new Error(`Session "${baseSessionId}" has no forks yet; pass forkSessionId explicitly.`);
    const fork = await store.getTrace(forkId);
    if (!fork) throw new Error(`No trace for session "${forkId}".`);
    return diffTraces(base, fork);
  },
});
