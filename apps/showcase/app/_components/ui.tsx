"use client";

import { LoaderCircle } from "lucide-react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { cx } from "../_lib/format";

// Small pieces for the live-session pane, in the page's taste: one indigo for actions, hairlines, 4px radius.

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

// Every variant sets its own text color, so nothing upstream has to reset button color.
const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: "border border-orange bg-orange text-white hover:bg-orange-t hover:border-orange-t",
  secondary: "border border-[#b9b9f9] bg-sheet text-orange hover:border-orange hover:text-orange-t",
  ghost: "border border-transparent bg-transparent text-ink-muted hover:bg-stage hover:text-ink",
  danger: "border border-ruby/50 bg-sheet text-ruby hover:border-ruby",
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
        "inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded font-normal transition-[color,background-color,border-color,transform] duration-300 ease-[cubic-bezier(0.25,1,0.5,1)] active:scale-[0.97]",
        "disabled:cursor-not-allowed disabled:opacity-45 disabled:active:scale-100",
        size === "sm" ? "h-8 px-2.5 text-[13px]" : "h-9 px-3.5 text-[14px]",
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
        "inline-flex items-center gap-1 rounded-[3px] border px-1.5 py-px font-mono text-[11px] leading-4",
        className ?? "border-hair text-ink-faint",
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
    <div className="flex min-h-[60px] flex-wrap items-center justify-between gap-2 border-b border-hair px-5 py-2.5">
      <div className="flex min-w-0 items-center gap-2">
        {icon ? <span className="text-ink-faint">{icon}</span> : null}
        <h2 className="truncate text-[15px] font-normal tracking-tight text-ink">{title}</h2>
        {meta ? <span className="truncate font-mono text-[11px] text-ink-faint">{meta}</span> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-1.5">{actions}</div> : null}
    </div>
  );
}

export function ErrorNote({ message, onRetry }: { readonly message: string; readonly onRetry?: () => void }) {
  return (
    <div role="alert" className="flex items-start justify-between gap-3 rounded border border-ruby/30 bg-[#fff5f7] px-3 py-2 text-[13px] text-ruby">
      <span className="font-mono">{message}</span>
      {onRetry ? (
        <button type="button" onClick={onRetry} className="shrink-0 text-orange underline-offset-2 hover:text-ink">
          Retry
        </button>
      ) : null}
    </div>
  );
}
