/**
 * Which model backend the showcase runs on, chosen once from the server's environment:
 *
 * - `mock`: `SHOWCASE_MOCK_MODEL=1` (the offline demo) or `EVE_EVALUATION=1` (local `eve eval`).
 *   The scripted model in `mock-model.ts`. Wins over any key.
 * - `gateway`: `AI_GATEWAY_API_KEY` or `VERCEL_OIDC_TOKEN` is set, or no key is set at all (eve dev
 *   can still reach the gateway through `/login`). `auto()` routes each turn through AI Gateway.
 * - `anthropic`: only `ANTHROPIC_API_KEY` is set. Every model call goes straight to the Anthropic
 *   API: hard roles (what `auto()` sends to Opus) on Claude Opus 5.5, fast roles (what it sends to
 *   GPT-6 Luna) on Claude Sonnet 5.5. `SHOWCASE_ANTHROPIC_MODEL` overrides the main model.
 *
 * Pure and free of eve imports, so the Next.js page can read it too.
 */

export type ModelRouteKind = "mock" | "gateway" | "anthropic";

export type ModelRoute =
  | { readonly kind: "mock" }
  | { readonly kind: "gateway" }
  | { readonly kind: "anthropic"; readonly mainModel: string };

/** Native Anthropic model IDs for the two roles `auto()` picks between. */
export const ANTHROPIC_MODELS = {
  hard: "claude-opus-5-5",
  fast: "claude-sonnet-5-5",
} as const;

/** Both direct Claude models have a 1M-token window; eve needs it stated for a model instance. */
export const ANTHROPIC_CONTEXT_WINDOW_TOKENS = 1_000_000;

type Env = Readonly<Record<string, string | undefined>>;

const isSet = (value: string | undefined): boolean => value !== undefined && value.trim().length > 0;

export function modelRoute(env: Env = process.env): ModelRoute {
  if (env.EVE_EVALUATION === "1" || env.SHOWCASE_MOCK_MODEL === "1") return { kind: "mock" };
  if (isSet(env.AI_GATEWAY_API_KEY) || isSet(env.VERCEL_OIDC_TOKEN)) return { kind: "gateway" };
  if (isSet(env.ANTHROPIC_API_KEY)) {
    const override = env.SHOWCASE_ANTHROPIC_MODEL?.trim();
    return { kind: "anthropic", mainModel: override ? anthropicModelId(override) : ANTHROPIC_MODELS.hard };
  }
  return { kind: "gateway" };
}

/**
 * The native Anthropic model for a model ID the UI or a trace uses: a gateway ID
 * (`anthropic/claude-opus-5.5`, `anthropic/claude-sonnet-5-5`) loses its prefix and dots, a bare
 * `claude-*` ID stays, and an OpenAI fast model (`openai/gpt-6-luna`) maps to the fast role. Any
 * other provider's model can't run without the gateway, so it maps to the hard role.
 */
export function anthropicModelId(id: string): string {
  const trimmed = id.trim();
  const [provider, name] = trimmed.includes("/") ? (trimmed.split("/", 2) as [string, string]) : ["anthropic", trimmed];
  if (provider === "anthropic" && name.startsWith("claude-")) return name.replace(/\./g, "-");
  if (provider === "openai" && /luna|mini|nano|fast/.test(name)) return ANTHROPIC_MODELS.fast;
  return ANTHROPIC_MODELS.hard;
}

export interface ForkModelOption {
  readonly id: string;
  readonly label: string;
}

const GATEWAY_FORK_MODELS: readonly ForkModelOption[] = [
  { id: "anthropic/claude-opus-5-5", label: "Claude Opus 5.5" },
  { id: "openai/gpt-6-luna", label: "GPT-6 Luna" },
  { id: "anthropic/claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
];

/**
 * Without the gateway only Claude models run, so GPT-6 Luna isn't offered. The IDs use the form eve
 * records a direct Claude model under in traces (`anthropic/claude-opus-5.5`), so a fork's lane
 * names its model the way the run's header does.
 */
const ANTHROPIC_FORK_MODELS: readonly ForkModelOption[] = [
  { id: "anthropic/claude-opus-5.5", label: "Claude Opus 5.5" },
  { id: "anthropic/claude-sonnet-5.5", label: "Claude Sonnet 5.5" },
  { id: "anthropic/claude-haiku-5.5", label: "Claude Haiku 5.5" },
];

/** The models the fork form offers in "Model". */
export function forkModelOptions(kind: ModelRouteKind): readonly ForkModelOption[] {
  return kind === "anthropic" ? ANTHROPIC_FORK_MODELS : GATEWAY_FORK_MODELS;
}

/** The devtools channel tells a live fork its model with this line (see `liveForkContext`). */
const FORK_MODEL_LINE = /^Model for this run: (\S+)/m;

/**
 * The model a live fork asked for, read from the context its first message carries. Accepts AI
 * SDK model messages (string content or text parts); returns null for an ordinary session.
 */
export function forkModelOf(messages: readonly unknown[]): string | null {
  for (const message of messages) {
    for (const text of textsOf(message)) {
      const match = FORK_MODEL_LINE.exec(text);
      if (match) return match[1]!;
    }
  }
  return null;
}

function textsOf(message: unknown): string[] {
  if (typeof message !== "object" || message === null) return [];
  const { role, content } = message as { role?: unknown; content?: unknown };
  if (role !== "user") return [];
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  return content.flatMap((part: unknown) =>
    typeof part === "object" && part !== null && (part as { type?: unknown }).type === "text"
      ? [String((part as { text?: unknown }).text ?? "")]
      : [],
  );
}
