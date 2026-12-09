"use client";

import { LoaderCircle, X } from "lucide-react";
import { useEffect, useId, useRef, type ButtonHTMLAttributes, type ReactNode } from "react";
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
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:ring-offset-1 focus-visible:ring-offset-canvas",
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

/** Close on Escape and keep focus inside the dialog while it's open. */
function useDialogBehavior(open: boolean, onClose: () => void) {
  const panelRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    const focusable = panel?.querySelector<HTMLElement>("[data-autofocus], textarea, input, select, button");
    focusable?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      previous?.focus?.();
    };
  }, [open]);

  return panelRef;
}

export function Modal({
  open,
  onClose,
  title,
  subtitle,
  icon,
  children,
  footer,
  width = "max-w-3xl",
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly title: string;
  readonly subtitle?: ReactNode;
  readonly icon?: ReactNode;
  readonly children: ReactNode;
  readonly footer?: ReactNode;
  readonly width?: string;
}) {
  const panelRef = useDialogBehavior(open, onClose);
  const titleId = useId();
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        aria-label="Close dialog"
        className="absolute inset-0 cursor-default bg-black/70 backdrop-blur-[2px]"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={cx(
          "modal-in relative flex max-h-[88vh] w-full flex-col overflow-hidden rounded-xl border border-hairline-strong bg-surface shadow-2xl shadow-black",
          width,
        )}
      >
        <DialogHeader titleId={titleId} title={title} subtitle={subtitle} icon={icon} onClose={onClose} />
        <div className="min-h-0 flex-1 overflow-auto">{children}</div>
        {footer ? <div className="border-t border-hairline bg-canvas/60 px-5 py-3">{footer}</div> : null}
      </div>
    </div>
  );
}

export function Drawer({
  open,
  onClose,
  title,
  subtitle,
  icon,
  children,
  footer,
}: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly title: string;
  readonly subtitle?: ReactNode;
  readonly icon?: ReactNode;
  readonly children: ReactNode;
  readonly footer?: ReactNode;
}) {
  const panelRef = useDialogBehavior(open, onClose);
  const titleId = useId();
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <button
        type="button"
        aria-label="Close drawer"
        className="absolute inset-0 cursor-default bg-black/60"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="drawer-in relative flex h-full w-full max-w-xl flex-col border-l border-hairline-strong bg-surface shadow-2xl shadow-black"
      >
        <DialogHeader titleId={titleId} title={title} subtitle={subtitle} icon={icon} onClose={onClose} />
        <div className="min-h-0 flex-1 overflow-auto">{children}</div>
        {footer ? <div className="border-t border-hairline bg-canvas/60 px-5 py-3">{footer}</div> : null}
      </div>
    </div>
  );
}

function DialogHeader({
  titleId,
  title,
  subtitle,
  icon,
  onClose,
}: {
  readonly titleId: string;
  readonly title: string;
  readonly subtitle?: ReactNode;
  readonly icon?: ReactNode;
  readonly onClose: () => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-hairline px-5 py-3.5">
      <div className="flex min-w-0 items-start gap-2.5">
        {icon ? <span className="mt-0.5 text-ink-muted">{icon}</span> : null}
        <div className="min-w-0">
          <h3 id={titleId} className="text-sm font-semibold tracking-tight">
            {title}
          </h3>
          {subtitle ? <div className="mt-0.5 truncate font-mono text-[11px] text-ink-faint">{subtitle}</div> : null}
        </div>
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label="Close"
        className="rounded p-1 text-ink-faint transition-colors hover:bg-raised hover:text-ink"
      >
        <X className="size-4" />
      </button>
    </div>
  );
}
