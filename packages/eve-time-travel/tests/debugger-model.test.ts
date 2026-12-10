import { describe, expect, it } from "@effect/vitest";
import { debuggerModelRoute } from "../extension/lib/debugger-model";

describe("debuggerModelRoute", () => {
  it("stays on AI Gateway when gateway credentials are set, even beside an Anthropic key", () => {
    expect(debuggerModelRoute({ AI_GATEWAY_API_KEY: "k", ANTHROPIC_API_KEY: "a" })).toEqual({
      kind: "gateway",
      model: "anthropic/claude-opus-5.5",
    });
    expect(debuggerModelRoute({ VERCEL_OIDC_TOKEN: "t" }).kind).toBe("gateway");
  });

  it("calls Anthropic directly when only an Anthropic key is set", () => {
    expect(debuggerModelRoute({ ANTHROPIC_API_KEY: "a", AI_GATEWAY_API_KEY: " " })).toEqual({
      kind: "anthropic",
      model: "claude-opus-5-5",
    });
  });

  it("falls back to the gateway ID without any key (eve dev /login)", () => {
    expect(debuggerModelRoute({}).kind).toBe("gateway");
  });
});
