import { defineEvalConfig } from "eve/evals";

// Local `eve eval` boots the agent with EVE_EVALUATION=1, so agent/agent.ts swaps the
// auto() router for a scripted mockModel and the whole suite runs offline with no API keys.
// No judge is configured on purpose: every assertion here is deterministic.
export default defineEvalConfig({
  maxConcurrency: 4,
  timeoutMs: 120_000,
});
