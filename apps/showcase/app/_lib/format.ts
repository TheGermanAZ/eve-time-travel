import type { SpanKind, SpanStatus, TraceRecord } from "eve-time-travel/contracts";

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const full = new Intl.NumberFormat("en-US");

export function formatTokens(value: number): string {
  return Math.abs(value) >= 10_000 ? compact.format(value) : full.format(value);
}

export function formatSigned(value: number, format: (n: number) => string = formatTokens): string {
  if (value === 0) return "±0";
  return `${value > 0 ? "+" : "−"}${format(Math.abs(value))}`;
}

export function formatDuration(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return "—";
  const abs = Math.abs(ms);
  if (abs < 1000) return `${Math.round(ms)}ms`;
  if (abs < 60_000) return `${(ms / 1000).toFixed(abs < 10_000 ? 2 : 1)}s`;
  const minutes = Math.floor(abs / 60_000);
  const seconds = Math.round((abs % 60_000) / 1000);
  return `${ms < 0 ? "-" : ""}${minutes}m${seconds.toString().padStart(2, "0")}s`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function formatRelative(iso: string, now: number = Date.now()): string {
  const then = Date.parse(iso);
  if (Number.isNaN(then)) return iso;
  const diff = Math.round((now - then) / 1000);
  if (diff < 45) return "just now";
  if (diff < 3600) return `${Math.round(diff / 60)}m ago`;
  if (diff < 86_400) return `${Math.round(diff / 3600)}h ago`;
  return `${Math.round(diff / 86_400)}d ago`;
}

export function shortId(id: string): string {
  return id.length <= 12 ? id : `${id.slice(0, 6)}…${id.slice(-4)}`;
}

export function totalTokens(trace: Pick<TraceRecord, "totalTokensIn" | "totalTokensOut">): number {
  return trace.totalTokensIn + trace.totalTokensOut;
}

export function previewJson(value: unknown, max = 160): string {
  if (value === undefined) return "—";
  let text: string;
  try {
    text = typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    text = String(value);
  }
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function prettyJson(value: unknown): string {
  if (value === undefined) return "";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export const STATUS_STYLES: Record<SpanStatus, { dot: string; text: string; label: string }> = {
  running: { dot: "bg-orange motion-safe:animate-pulse", text: "text-orange-t", label: "running" },
  completed: { dot: "bg-teal", text: "text-teal", label: "completed" },
  failed: { dot: "bg-ruby", text: "text-ruby", label: "failed" },
  paused: { dot: "bg-orange", text: "text-orange-t", label: "paused" },
  cancelled: { dot: "bg-ink-faint", text: "text-ink-muted", label: "cancelled" },
};

export const KIND_STYLES: Record<SpanKind, { bar: string; chip: string; label: string }> = {
  session: { bar: "bg-ink-faint", chip: "border-rule text-ink-muted", label: "session" },
  turn: { bar: "bg-ink-faint", chip: "border-rule text-ink-muted", label: "turn" },
  model: { bar: "bg-ink", chip: "border-ink/40 text-ink", label: "model" },
  tool: { bar: "bg-teal", chip: "border-teal/50 text-teal", label: "tool" },
  "code-mode": { bar: "bg-olive", chip: "border-olive/50 text-olive", label: "code mode" },
  workflow: { bar: "bg-olive", chip: "border-olive/50 text-olive", label: "workflow" },
  approval: { bar: "bg-orange", chip: "border-orange/50 text-orange-t", label: "approval" },
  subagent: { bar: "bg-ink-muted", chip: "border-ink-muted/50 text-ink-muted", label: "subagent" },
};

/**
 * The debugger subagent as eve names it: the extension's `subagents/debugger/` prefixed with the
 * mount namespace, which is the mount's filename. The contract mounts it as
 * `agent/extensions/time_travel.ts`; a different filename changes this prefix.
 */
export const DEBUGGER_SUBAGENT = "time_travel__debugger";

export const MODEL_OVERRIDES = [
  { id: "anthropic/claude-opus-5-5", label: "Claude Opus 5.5" },
  { id: "openai/gpt-6-luna", label: "GPT-6 Luna" },
  { id: "anthropic/claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
] as const;

export function cx(...classes: ReadonlyArray<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(" ");
}
