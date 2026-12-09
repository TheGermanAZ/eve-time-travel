"use client";

import { LoaderCircle } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "../_lib/format";

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: "bg-ink text-canvas hover:bg-white border border-ink",
  secondary: "bg-raised text-ink border border-hairline-strong hover:border-zinc-500 hover:bg-zinc-900",
  ghost: "bg-transparent text-ink-muted border border-transparent hover:text-ink hover:bg-raised",
  danger: "bg-rose-950/40 text-rose-200 border border-rose-900 hover:bg-rose-900/50",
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
        "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md font-medium transition-colors",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/70 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas",
        "disabled:cursor-not-allowed disabled:opacity-45",
        size === "sm" ? "h-7 px-2.5 text-xs" : "h-8 px-3 text-[13px]",
        BUTTON_VARIANTS[variant],
        className,
      )}
      {...rest}
    >
      {loading ? <LoaderCircle className="size-3.5 animate-spin" aria-hidden /> : icon}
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
        "inline-flex items-center gap-1 rounded border px-1.5 py-px font-mono text-[10px] uppercase leading-4 tracking-wide",
        className ?? "border-hairline-strong text-ink-muted",
      )}
    >
      {children}
    </span>
  );
}

export function Spinner({ className }: { readonly className?: string }) {
  return <LoaderCircle className={cx("size-3.5 animate-spin text-ink-faint", className)} aria-hidden />;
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
    <div className="flex items-center justify-between gap-3 border-b border-hairline px-4 py-2.5">
      <div className="flex min-w-0 items-center gap-2">
        {icon ? <span className="text-ink-faint">{icon}</span> : null}
        <h2 className="truncate text-[13px] font-semibold tracking-tight text-ink">{title}</h2>
        {meta ? <span className="truncate font-mono text-[11px] text-ink-faint">{meta}</span> : null}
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
    <div className="min-w-0 rounded-md border border-hairline bg-surface px-3 py-2">
      <div className="font-mono text-[10px] uppercase tracking-wider text-ink-faint">{label}</div>
      <div
        className={cx(
          "tabular mt-0.5 truncate font-mono text-sm",
          tone === "good" && "text-emerald-300",
          tone === "bad" && "text-rose-300",
          (!tone || tone === "neutral") && "text-ink",
        )}
      >
        {value}
      </div>
    </div>
  );
}

export function ErrorNote({ message, onRetry }: { readonly message: string; readonly onRetry?: () => void }) {
  return (
    <div
      role="alert"
      className="flex items-start justify-between gap-3 rounded-md border border-rose-900/70 bg-rose-950/30 px-3 py-2 text-xs text-rose-200"
    >
      <span className="font-mono">{message}</span>
      {onRetry ? (
        <button type="button" onClick={onRetry} className="shrink-0 underline underline-offset-2 hover:text-white">
          Retry
        </button>
      ) : null}
    </div>
  );
}
