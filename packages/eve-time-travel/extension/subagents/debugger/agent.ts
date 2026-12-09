import { defineAgent } from "eve";

/**
 * Mounted as `<mount>__debugger` (for example `time_travel__debugger`).
 * A consumer can override this subagent from its mount directory to pick another model.
 */
export default defineAgent({
  description:
    "Trace debugging specialist. Delegate when a run looped, a tool kept failing, context or token usage spiked, or a reply went wrong: give it the session id (or ask it to find the latest failed run). It inspects the captured trace, names the root cause with step numbers, proposes a counterfactual fork to test the fix, compares forks, and can generate a regression eval.",
  model: "anthropic/claude-opus-5.5",
});
