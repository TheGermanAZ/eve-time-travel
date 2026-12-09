"use client";

import { type ComponentProps, createContext, useContext } from "react";
import { Button } from "@/components/ui/button";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Progress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";

const PERCENT_MAX = 100;
const ICON_RADIUS = 10;
const ICON_VIEWBOX = 24;
const ICON_CENTER = 12;
const ICON_STROKE_WIDTH = 2;

/** Token usage as eve's `usage(view)` reports it (`eve/events` `Usage`). */
export type ContextUsage = {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly costUsd?: number;
};

type ContextSchema = {
  usedTokens: number;
  maxTokens: number;
  usage?: ContextUsage;
  modelId?: string;
};

const ContextContext = createContext<ContextSchema | null>(null);

const useContextValue = () => {
  const context = useContext(ContextContext);
  if (!context) throw new Error("Context components must be used within Context");
  return context;
};

const compact = new Intl.NumberFormat("en-US", { notation: "compact" });
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 });

export type ContextProps = ComponentProps<typeof HoverCard> & ContextSchema;

export const Context = ({ usedTokens, maxTokens, usage, modelId, ...props }: ContextProps) => (
  <ContextContext.Provider value={{ usedTokens, maxTokens, usage, modelId }}>
    <HoverCard closeDelay={0} openDelay={0} {...props} />
  </ContextContext.Provider>
);

const ContextIcon = () => {
  const { usedTokens, maxTokens } = useContextValue();
  const circumference = 2 * Math.PI * ICON_RADIUS;
  const usedPercent = maxTokens > 0 ? Math.min(1, usedTokens / maxTokens) : 0;
  const dashOffset = circumference * (1 - usedPercent);
  return (
    <svg
      aria-label="Model context usage"
      height="20"
      role="img"
      style={{ color: "currentcolor" }}
      viewBox={`0 0 ${ICON_VIEWBOX} ${ICON_VIEWBOX}`}
      width="20"
    >
      <circle cx={ICON_CENTER} cy={ICON_CENTER} fill="none" opacity="0.25" r={ICON_RADIUS} stroke="currentColor" strokeWidth={ICON_STROKE_WIDTH} />
      <circle
        cx={ICON_CENTER}
        cy={ICON_CENTER}
        fill="none"
        opacity="0.7"
        r={ICON_RADIUS}
        stroke="currentColor"
        strokeDasharray={`${circumference} ${circumference}`}
        strokeDashoffset={dashOffset}
        strokeLinecap="round"
        strokeWidth={ICON_STROKE_WIDTH}
        style={{ transformOrigin: "center", transform: "rotate(-90deg)" }}
      />
    </svg>
  );
};

export type ContextTriggerProps = ComponentProps<typeof Button>;

export const ContextTrigger = ({ children, ...props }: ContextTriggerProps) => {
  const { usedTokens, maxTokens } = useContextValue();
  const usedPercent = maxTokens > 0 ? usedTokens / maxTokens : 0;
  const renderedPercent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 }).format(usedPercent);
  return (
    <HoverCardTrigger asChild>
      {children ?? (
        <Button type="button" variant="ghost" {...props}>
          <span className="font-medium text-muted-foreground">{renderedPercent}</span>
          <ContextIcon />
        </Button>
      )}
    </HoverCardTrigger>
  );
};

export type ContextContentProps = ComponentProps<typeof HoverCardContent>;

export const ContextContent = ({ className, ...props }: ContextContentProps) => (
  <HoverCardContent className={cn("min-w-60 divide-y overflow-hidden p-0", className)} {...props} />
);

export type ContextContentHeaderProps = ComponentProps<"div">;

export const ContextContentHeader = ({ children, className, ...props }: ContextContentHeaderProps) => {
  const { usedTokens, maxTokens } = useContextValue();
  const usedPercent = maxTokens > 0 ? usedTokens / maxTokens : 0;
  const displayPct = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 }).format(usedPercent);
  return (
    <div className={cn("w-full space-y-2 p-3", className)} {...props}>
      {children ?? (
        <>
          <div className="flex items-center justify-between gap-3 text-xs">
            <p>{displayPct}</p>
            <p className="font-mono text-muted-foreground">
              {compact.format(usedTokens)} / {compact.format(maxTokens)}
            </p>
          </div>
          <Progress className="bg-muted" value={Math.min(PERCENT_MAX, usedPercent * PERCENT_MAX)} />
        </>
      )}
    </div>
  );
};

export type ContextContentBodyProps = ComponentProps<"div">;

export const ContextContentBody = ({ children, className, ...props }: ContextContentBodyProps) => (
  <div className={cn("w-full space-y-1 p-3", className)} {...props}>
    {children}
  </div>
);

export type ContextContentFooterProps = ComponentProps<"div">;

export const ContextContentFooter = ({ children, className, ...props }: ContextContentFooterProps) => {
  const { usage, modelId } = useContextValue();
  return (
    <div
      className={cn("flex w-full items-center justify-between gap-3 bg-secondary p-3 text-xs", className)}
      {...props}
    >
      {children ?? (
        <>
          <span className="truncate text-muted-foreground">{modelId ?? "Total cost"}</span>
          <span>{usage?.costUsd !== undefined ? usd.format(usage.costUsd) : "—"}</span>
        </>
      )}
    </div>
  );
};

function UsageRow({ label, tokens, className, ...props }: ComponentProps<"div"> & { label: string; tokens: number }) {
  return (
    <div className={cn("flex items-center justify-between text-xs", className)} {...props}>
      <span className="text-muted-foreground">{label}</span>
      <span className="font-mono">{compact.format(tokens)}</span>
    </div>
  );
}

export type ContextUsageRowProps = ComponentProps<"div">;

export const ContextInputUsage = (props: ContextUsageRowProps) => {
  const { usage } = useContextValue();
  return usage?.inputTokens ? <UsageRow label="Input" tokens={usage.inputTokens} {...props} /> : null;
};

export const ContextOutputUsage = (props: ContextUsageRowProps) => {
  const { usage } = useContextValue();
  return usage?.outputTokens ? <UsageRow label="Output" tokens={usage.outputTokens} {...props} /> : null;
};

export const ContextCacheUsage = (props: ContextUsageRowProps) => {
  const { usage } = useContextValue();
  const cached = (usage?.cacheReadTokens ?? 0) + (usage?.cacheWriteTokens ?? 0);
  return cached ? <UsageRow label="Cache" tokens={cached} {...props} /> : null;
};
