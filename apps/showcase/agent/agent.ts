import { defineAgent } from "eve";
import { auto, defineDynamic } from "eve/models";
import { showcaseMockModel } from "./lib/mock-model";

/**
 * Production routes each turn through Vercel AI Gateway: TypeSafe AI's Jev decision model
 * (`typesafe-ai/jev`, the `auto()` default) picks Opus for hard engineering work and GPT-6 Luna
 * for routine lookups, and falls back to Sonnet if the decider is unavailable.
 *
 * Local `eve eval` runs set `EVE_EVALUATION=1` before booting the agent, and the agent then uses
 * a deterministic scripted model, so the eval suite passes offline without paid API keys.
 * Set `SHOWCASE_MOCK_MODEL=1` to demo the agent offline under `eve dev` as well.
 */
const offline =
  process.env.EVE_EVALUATION === "1" || process.env.SHOWCASE_MOCK_MODEL === "1";

export default defineAgent({
  reasoning: "high",
  // Both branches are dynamic model selections, so the agent's definition has one shape. The
  // mock isn't in the AI Gateway catalog, so its selection states its context window.
  model: offline
    ? defineDynamic(() => ({ model: showcaseMockModel, modelContextWindowTokens: 1_000_000 }))
    : auto({
        fallback: "anthropic/claude-sonnet-5-5",
        options: {
          "anthropic/claude-opus-5-5":
            "Incident triage, multi-service root-cause analysis, release go/no-go judgment, " +
            "writing Code Mode programs, and planning production mitigations",
          "openai/gpt-6-luna":
            "Routine single-service lookups, status summaries, and short follow-up answers " +
            "where fast completion matters",
        },
      }),
});
