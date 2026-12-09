"use client";

import type { ToolUIPart } from "ai";
import {
  CheckCircleIcon,
  ChevronDownIcon,
  CircleIcon,
  ClockIcon,
  WrenchIcon,
  XCircleIcon,
} from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { cn } from "@/lib/utils";
import { CodeBlock } from "./code-block";

export type ToolProps = ComponentProps<typeof Collapsible>;

export const Tool = ({ className, ...props }: ToolProps) => (
  <Collapsible className={cn("not-prose mb-4 w-full rounded-md border", className)} {...props} />
);

export type ToolHeaderProps = {
  title?: string;
  type: string;
  state: ToolUIPart["state"];
  /** Overrides the badge text, e.g. to show the source system's own state name. */
  statusLabel?: string;
  icon?: ReactNode;
  /** Extra badges after the title. */
  meta?: ReactNode;
  className?: string;
};

const STATUS_LABELS: Record<ToolUIPart["state"], string> = {
  "input-streaming": "Pending",
  "input-available": "Running",
  "approval-requested": "Awaiting Approval",
  "approval-responded": "Responded",
  "output-available": "Completed",
  "output-error": "Error",
  "output-denied": "Denied",
};

const STATUS_ICONS: Record<ToolUIPart["state"], ReactNode> = {
  "input-streaming": <CircleIcon className="size-4" />,
  "input-available": <ClockIcon className="size-4 animate-pulse" />,
  "approval-requested": <ClockIcon className="size-4 text-yellow-600" />,
  "approval-responded": <CheckCircleIcon className="size-4 text-blue-600" />,
  "output-available": <CheckCircleIcon className="size-4 text-green-600" />,
  "output-error": <XCircleIcon className="size-4 text-red-600" />,
  "output-denied": <XCircleIcon className="size-4 text-orange-600" />,
};

export const getStatusBadge = (status: ToolUIPart["state"], label?: string) => (
  <Badge className="gap-1.5 rounded-full text-xs" variant="secondary">
    {STATUS_ICONS[status]}
    {label ?? STATUS_LABELS[status]}
  </Badge>
);

export const ToolHeader = ({ className, title, type, state, statusLabel, icon, meta, ...props }: ToolHeaderProps) => (
  <CollapsibleTrigger className={cn("group flex w-full items-center justify-between gap-4 p-3", className)} {...props}>
    <div className="flex min-w-0 items-center gap-2">
      {icon ?? <WrenchIcon className="size-4 shrink-0 text-muted-foreground" />}
      <span className="truncate text-sm font-medium">{title ?? type.split("-").slice(1).join("-")}</span>
      {meta}
    </div>
    <div className="flex shrink-0 items-center gap-2">
      {getStatusBadge(state, statusLabel)}
      <ChevronDownIcon className="size-4 text-muted-foreground transition-transform group-data-[state=open]:rotate-180" />
    </div>
  </CollapsibleTrigger>
);

export type ToolContentProps = ComponentProps<typeof CollapsibleContent>;

export const ToolContent = ({ className, ...props }: ToolContentProps) => (
  <CollapsibleContent
    className={cn(
      "text-popover-foreground outline-none data-[state=closed]:animate-out data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=closed]:slide-out-to-top-2 data-[state=open]:slide-in-from-top-2",
      className,
    )}
    {...props}
  />
);

function stringify(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2) ?? "";
  } catch {
    return String(value);
  }
}

export type ToolInputProps = ComponentProps<"div"> & {
  input: unknown;
};

export const ToolInput = ({ className, input, ...props }: ToolInputProps) => (
  <div className={cn("space-y-2 overflow-hidden p-4", className)} {...props}>
    <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Parameters</h4>
    <div className="rounded-md bg-muted/50">
      <CodeBlock code={stringify(input)} language="json" className="max-h-64" />
    </div>
  </div>
);

export type ToolOutputProps = ComponentProps<"div"> & {
  output: unknown;
  errorText?: string;
};

export const ToolOutput = ({ className, output, errorText, ...props }: ToolOutputProps) => {
  if (!(output !== undefined || errorText)) return null;
  return (
    <div className={cn("space-y-2 p-4", className)} {...props}>
      <h4 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {errorText ? "Error" : "Result"}
      </h4>
      <div
        className={cn(
          "overflow-x-auto rounded-md text-xs [&_table]:w-full",
          errorText ? "bg-destructive/10 text-destructive" : "bg-muted/50 text-foreground",
        )}
      >
        {errorText ? <div className="p-3">{errorText}</div> : null}
        {output !== undefined ? (
          <CodeBlock code={stringify(output)} language="json" className="max-h-64" />
        ) : null}
      </div>
    </div>
  );
};
