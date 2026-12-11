import { describe, expect, it } from "vitest";
import { anthropicModelId, forkModelOf, forkModelOptions, modelRoute } from "../agent/lib/model-route";

describe("modelRoute", () => {
  it("keeps the mock ahead of every key", () => {
    expect(modelRoute({ SHOWCASE_MOCK_MODEL: "1", AI_GATEWAY_API_KEY: "g", ANTHROPIC_API_KEY: "a" })).toEqual({ kind: "mock" });
    expect(modelRoute({ EVE_EVALUATION: "1", ANTHROPIC_API_KEY: "a" })).toEqual({ kind: "mock" });
  });

  it("stays on the gateway when gateway credentials are set, even beside an Anthropic key", () => {
    expect(modelRoute({ AI_GATEWAY_API_KEY: "g", ANTHROPIC_API_KEY: "a" })).toEqual({ kind: "gateway" });
    expect(modelRoute({ VERCEL_OIDC_TOKEN: "t", ANTHROPIC_API_KEY: "a" })).toEqual({ kind: "gateway" });
  });

  it("calls Anthropic directly on Opus 5.5 with only an Anthropic key", () => {
    expect(modelRoute({ ANTHROPIC_API_KEY: "a", AI_GATEWAY_API_KEY: "" })).toEqual({ kind: "anthropic", mainModel: "claude-opus-5-5" });
  });

  it("lets SHOWCASE_ANTHROPIC_MODEL pick the main model, in either ID form", () => {
    expect(modelRoute({ ANTHROPIC_API_KEY: "a", SHOWCASE_ANTHROPIC_MODEL: "claude-sonnet-5-5" })).toEqual({
      kind: "anthropic",
      mainModel: "claude-sonnet-5-5",
    });
    expect(modelRoute({ ANTHROPIC_API_KEY: "a", SHOWCASE_ANTHROPIC_MODEL: "anthropic/claude-haiku-5.5" })).toEqual({
      kind: "anthropic",
      mainModel: "claude-haiku-5-5",
    });
  });

  it("falls back to the gateway with no key at all (eve dev /login)", () => {
    expect(modelRoute({})).toEqual({ kind: "gateway" });
  });
});

describe("anthropicModelId", () => {
  it("maps the roles auto() chose between", () => {
    expect(anthropicModelId("anthropic/claude-opus-5-5")).toBe("claude-opus-5-5");
    expect(anthropicModelId("anthropic/claude-opus-5.5")).toBe("claude-opus-5-5");
    expect(anthropicModelId("openai/gpt-6-luna")).toBe("claude-sonnet-5-5");
    expect(anthropicModelId("openai/gpt-6-luna-fast")).toBe("claude-sonnet-5-5");
    expect(anthropicModelId("claude-sonnet-5-5")).toBe("claude-sonnet-5-5");
    expect(anthropicModelId("openai/gpt-6-sol")).toBe("claude-opus-5-5");
  });
});

describe("forkModelOptions", () => {
  it("offers GPT-6 Luna only where the gateway can run it", () => {
    expect(forkModelOptions("gateway").map((option) => option.label)).toContain("GPT-6 Luna");
    const direct = forkModelOptions("anthropic");
    expect(direct.map((option) => option.label)).toEqual(["Claude Opus 5.5", "Claude Sonnet 5.5", "Claude Haiku 5.5"]);
    expect(direct.map((option) => anthropicModelId(option.id))).toEqual(["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]);
  });
});

describe("forkModelOf", () => {
  it("reads the model line a live fork's context carries", () => {
    const messages = [
      { role: "system", content: "Model for this run: ignored" },
      {
        role: "user",
        content: [
          { type: "text", text: "You are re-running a previous session (s1) from step 0.\nNo earlier tool calls are replayed." },
          { type: "text", text: "Model for this run: anthropic/claude-sonnet-5-5" },
        ],
      },
    ];
    expect(forkModelOf(messages)).toBe("anthropic/claude-sonnet-5-5");
    expect(forkModelOf([{ role: "user", content: "Model for this run: claude-haiku-5-5\n\nCheck checkout-api." }])).toBe("claude-haiku-5-5");
  });

  it("returns null for an ordinary session", () => {
    expect(forkModelOf([{ role: "user", content: "[scenario:gated-patch] Propose a mitigation." }])).toBeNull();
  });
});
