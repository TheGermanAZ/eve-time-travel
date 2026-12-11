/**
 * Where the debugger subagent's model calls go, from the server's credentials. A declared
 * subagent inherits nothing from its parent, so it picks its own route:
 *
 * - AI Gateway (`AI_GATEWAY_API_KEY` or `VERCEL_OIDC_TOKEN`), or no key at all, since eve dev can
 *   reach the gateway through `/login`: Claude Opus 5.5 by its gateway ID.
 * - Only `ANTHROPIC_API_KEY`: Claude Opus 5.5 straight from the Anthropic API.
 */
export type DebuggerModelRoute =
  | { readonly kind: "gateway"; readonly model: string }
  | { readonly kind: "anthropic"; readonly model: string };

export const DEBUGGER_GATEWAY_MODEL = "anthropic/claude-opus-5.5";
export const DEBUGGER_ANTHROPIC_MODEL = "claude-opus-5-5";

const isSet = (value: string | undefined): boolean => value !== undefined && value.trim().length > 0;

export function debuggerModelRoute(env: Readonly<Record<string, string | undefined>> = process.env): DebuggerModelRoute {
  if (isSet(env.AI_GATEWAY_API_KEY) || isSet(env.VERCEL_OIDC_TOKEN)) return { kind: "gateway", model: DEBUGGER_GATEWAY_MODEL };
  if (isSet(env.ANTHROPIC_API_KEY)) return { kind: "anthropic", model: DEBUGGER_ANTHROPIC_MODEL };
  return { kind: "gateway", model: DEBUGGER_GATEWAY_MODEL };
}
