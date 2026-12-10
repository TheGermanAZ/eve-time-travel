"use client";

import { LoaderCircle } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "../_lib/format";
import type { StationState } from "../_lib/steps";

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger" | "go";

// Every variant sets its own text color, so nothing upstream has to reset button color.
const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: "border border-ink bg-ink text-sheet shadow-[0_1px_2px_rgb(26_27_24/0.25)] hover:bg-[#2e2f2a]",
  secondary: "border border-rule bg-sheet text-ink shadow-[0_1px_1px_rgb(26_27_24/0.1)] hover:bg-white",
  ghost: "border border-transparent bg-transparent text-ink-muted hover:bg-well hover:text-ink",
  danger: "border border-ruby/60 bg-sheet text-ruby hover:bg-ruby hover:text-sheet",
  go: "border border-olive bg-olive text-sheet shadow-[0_1px_2px_rgb(26_27_24/0.25)] hover:bg-[#2b4c2f]",
};

export function Button({
  variant = "secondary",
  size = "md",
  loading = false,
  icon,
  className,
  children,
  disabled,
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  readonly variant?: ButtonVariant;
  readonly size?: "sm" | "md";
  readonly loading?: boolean;
  readonly icon?: ReactNode;
}) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      className={cx(
        "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-lg font-semibold transition-colors",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange",
        "disabled:cursor-not-allowed disabled:opacity-55",
        size === "sm" ? "h-8 px-2.5 text-[13px]" : "h-9 px-3.5 text-[13.5px]",
        BUTTON_VARIANTS[variant],
        className,
      )}
      {...rest}
    >
      {loading ? <LoaderCircle className="size-3.5 motion-safe:animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}

export function Badge({
  children,
  className,
  title,
}: {
  readonly children: ReactNode;
  readonly className?: string;
  readonly title?: string;
}) {
  return (
    <span
      title={title}
      className={cx(
        "inline-flex items-center gap-1 rounded-md border px-1.5 py-px font-mono text-[11.5px] leading-4",
        className ?? "border-rule text-ink-muted",
      )}
    >
      {children}
    </span>
  );
}

export function Spinner({ className }: { readonly className?: string }) {
  return <LoaderCircle className={cx("size-3.5 text-ink-faint motion-safe:animate-spin", className)} aria-hidden />;
}

export function SectionHeader({
  icon,
  title,
  meta,
  actions,
}: {
  readonly icon?: ReactNode;
  readonly title: string;
  readonly meta?: ReactNode;
  readonly actions?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hair px-4 py-2.5">
      <div className="flex min-w-0 items-center gap-2">
        {icon ? <span className="text-ink-muted">{icon}</span> : null}
        <h2 className="truncate text-[15px] font-semibold tracking-tight text-ink">{title}</h2>
        {meta ? <span className="truncate font-mono text-[12px] text-ink-faint">{meta}</span> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-1.5">{actions}</div> : null}
    </div>
  );
}

export function Stat({
  label,
  value,
  tone,
}: {
  readonly label: string;
  readonly value: ReactNode;
  readonly tone?: "good" | "bad" | "neutral";
}) {
  return (
    <div className="min-w-0 bg-sheet px-2.5 py-2">
      <dt className="text-[12px] text-ink-muted">{label}</dt>
      <dd
        className={cx(
          "tabular mt-0.5 flex flex-wrap items-center gap-1 font-mono text-[14px] font-medium",
          tone === "good" && "text-olive",
          tone === "bad" && "text-ruby",
          (!tone || tone === "neutral") && "text-ink",
        )}
      >
        {value}
      </dd>
    </div>
  );
}

/** A hairline-ruled row of stats, like the prototype's metric strip. */
export function StatGrid({ children, className }: { readonly children: ReactNode; readonly className?: string }) {
  return (
    <dl
      className={cx(
        "grid gap-px overflow-hidden rounded-lg border border-hair bg-hair",
        className ?? "grid-cols-2 sm:grid-cols-4",
      )}
    >
      {children}
    </dl>
  );
}

export function ErrorNote({ message, onRetry }: { readonly message: string; readonly onRetry?: () => void }) {
  return (
    <div
      role="alert"
      className="flex items-start justify-between gap-3 rounded-lg border border-ruby/40 bg-[#fbeef0] px-3 py-2 text-[13px] text-ruby"
    >
      <span className="font-mono">{message}</span>
      {onRetry ? (
        <button
          type="button"
          onClick={onRetry}
          className="shrink-0 font-medium text-ruby underline underline-offset-2 hover:text-ink"
        >
          Retry
        </button>
      ) : null}
    </div>
  );
}

/** A pill-shaped status lamp for the instrument header. */
export function Lamp({
  tone,
  busy = false,
  icon,
  children,
}: {
  readonly tone: "ok" | "bad" | "wait";
  readonly busy?: boolean;
  readonly icon?: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <span className={cx("tt-lamp", tone === "ok" && "tt-lamp-ok", tone === "bad" && "tt-lamp-bad")}>
      {icon ?? (
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
          <circle className={busy ? "tt-pulse" : undefined} cx="5" cy="5" r="4" fill="currentColor" />
        </svg>
      )}
      {children}
    </span>
  );
}

const LIGHT = { red: "#F58BA0", green: "#5FC4B6", olive: "#A6CDA4", ink: "#EAE8E0", bg: "#171816", orange: "#F2925F" };
const DARK = { red: "#BE123C", green: "#0F766E", olive: "#365E3B", ink: "#1A1B18", bg: "#FAF9F5", orange: "#C84317" };

/** A 12px shape-coded glyph for a station state. `onDark` swaps to the readout's light inks. */
export function StationGlyph({ state, onDark = false }: { readonly state: StationState; readonly onDark?: boolean }) {
  const c = onDark ? LIGHT : DARK;
  let shape: ReactNode;
  switch (state) {
    case "error":
      shape = <path d="M6 .8 11.2 6 6 11.2.8 6z" fill={c.red} />;
      break;
    case "override":
      shape = <path d="M6 1.5 10.5 6 6 10.5 1.5 6z" fill={c.bg} stroke={c.olive} strokeWidth={1.8} />;
      break;
    case "code":
      shape = <rect x=".5" y="3" width="11" height="6" rx="3" fill={c.green} />;
      break;
    case "pending":
      shape = (
        <rect x="1.5" y="1.5" width="9" height="9" rx="1" fill="none" stroke={c.ink} strokeWidth={1.4} strokeDasharray="2.4 1.6" />
      );
      break;
    case "running":
      shape = <circle className="tt-pulse" cx="6" cy="6" r="4.5" fill={c.orange} />;
      break;
    case "skipped":
      shape = <circle cx="6" cy="6" r="4" fill="none" stroke={c.ink} strokeWidth={1.2} strokeDasharray="1.6 1.6" />;
      break;
    case "incomplete":
      shape = <circle cx="6" cy="6" r="4.3" fill="none" stroke={c.red} strokeWidth={2} />;
      break;
    case "completed":
      shape = (
        <>
          <circle cx="6" cy="6" r="5.5" fill={c.green} />
          <path d="M3.6 6.1 5.3 7.8 8.5 4.4" fill="none" stroke={c.bg} strokeWidth={1.4} strokeLinecap="round" strokeLinejoin="round" />
        </>
      );
      break;
    case "ok":
      shape = <circle cx="6" cy="6" r="5" fill={c.green} />;
      break;
  }
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className="shrink-0">
      {shape}
    </svg>
  );
}
