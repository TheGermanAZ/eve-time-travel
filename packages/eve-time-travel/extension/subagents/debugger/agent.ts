import { defineAgent } from "eve";
import { defineDynamic } from "eve/models";
import { anthropic } from "eve/models/anthropic";
import { debuggerModelRoute } from "../../lib/debugger-model";

/**
 * Mounted as `<mount>__debugger` (for example `time_travel__debugger`).
 * A consumer can override this subagent from its mount directory to pick another model.
 *
 * It runs on Claude Opus 5.5: through AI Gateway when the server has gateway credentials, or
 * directly on the Anthropic API when only `ANTHROPIC_API_KEY` is set.
 */
export default defineAgent({
  description:
    "Trace debugging specialist. Delegate when a run looped, a tool kept failing, context or token usage spiked, or a reply went wrong: give it the session id (or ask it to find the latest failed run). It inspects the captured trace, names the root cause with step numbers, proposes a counterfactual fork to test the fix, compares forks, and can generate a regression eval.",
  model: defineDynamic(() => {
    const route = debuggerModelRoute();
    // A direct model instance isn't in the gateway catalog under its own ID, so state its window.
    return route.kind === "anthropic"
      ? { model: anthropic(route.model), modelContextWindowTokens: 1_000_000 }
      : route.model;
  }),
});
