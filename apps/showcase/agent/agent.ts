import { defineAgent } from "eve";
import { auto, defineDynamic } from "eve/models";
import { anthropic } from "eve/models/anthropic";
import { showcaseMockModel } from "./lib/mock-model";
import { ANTHROPIC_CONTEXT_WINDOW_TOKENS, anthropicModelId, forkModelOf, modelRoute } from "./lib/model-route";

/**
 * Production routes each turn through Vercel AI Gateway: TypeSafe AI's Jev decision model
 * (`typesafe-ai/jev`, the `auto()` default) picks Opus for hard engineering work and GPT-6 Luna
 * for routine lookups, and falls back to Sonnet if the decider is unavailable.
 *
 * With only `ANTHROPIC_API_KEY` set (no AI Gateway credentials), every turn calls Anthropic
 * directly on Claude Opus 5.5 (`SHOWCASE_ANTHROPIC_MODEL` overrides it), and a live fork that
 * picked another model in the fork form runs on that model. See `lib/model-route.ts`.
 *
 * Local `eve eval` runs set `EVE_EVALUATION=1` before booting the agent, and the agent then uses
 * a deterministic scripted model, so the eval suite passes offline without paid API keys.
 * Set `SHOWCASE_MOCK_MODEL=1` to demo the agent offline under `eve dev` as well.
 */
const route = modelRoute();

export default defineAgent({
  reasoning: "high",
  // The mock and direct-Anthropic branches are dynamic model selections, like `auto()`, so the
  // agent's definition has one shape. Neither model is in the AI Gateway catalog under the ID it
  // reports, so each selection states its context window.
  model:
    route.kind === "mock"
      ? defineDynamic(() => ({ model: showcaseMockModel, modelContextWindowTokens: 1_000_000 }))
      : route.kind === "anthropic"
        ? defineDynamic(async (ctx) => {
            const forkModel = await ctx.memo("fork-model", async () => forkModelOf(await ctx.messages()));
            return {
              model: anthropic(forkModel ? anthropicModelId(forkModel) : route.mainModel),
              modelContextWindowTokens: ANTHROPIC_CONTEXT_WINDOW_TOKENS,
            };
          })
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
