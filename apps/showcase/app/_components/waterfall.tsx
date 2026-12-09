"use client";

import type { SpanKind, TraceRecord, TraceSpan, TraceToolCall } from "eve-time-travel/contracts";
import {
  visibleWaterfallRows,
  Waterfall as UiWaterfall,
  WaterfallAxis,
  WaterfallBar,
  WaterfallCell,
  WaterfallColumnHeader,
  type WaterfallData,
  type WaterfallDataItem,
  WaterfallHeaderRow,
  WaterfallIndicator,
  WaterfallRow,
  WaterfallRowHeader,
  WaterfallTick,
} from "@ui-sdk/react/waterfall";
import { Bot, ChevronRight, GitBranch } from "lucide-react";
import { useMemo, useState } from "react";
import { KIND_STYLES, STATUS_STYLES, cx, formatBytes, formatDuration, formatTokens, prettyJson } from "../_lib/format";
import { Badge, Button } from "./ui";

const FILTERABLE: readonly SpanKind[] = ["model", "tool", "code-mode", "workflow", "approval", "subagent", "turn"];

/** Spans are the source of truth; tool calls fill in when a trace was captured without spans. */
function rowsFor(trace: TraceRecord): readonly TraceSpan[] {
  const spans = trace.spans.filter((span) => span.kind !== "session");
  if (spans.length > 0) return spans;
  return trace.toolCalls.map(
    (call): TraceSpan => ({
      id: call.callId,
      turnId: call.turnId,
      stepIndex: call.stepIndex,
      kind: call.isCodeMode ? "code-mode" : call.isSubagent ? "subagent" : "tool",
      label: call.name,
      status: call.status,
      startedAt: call.startedAt,
      finishedAt: call.finishedAt,
      durationMs: call.durationMs,
    }),
  );
}

function spanEnd(span: TraceSpan): number {
  const start = Date.parse(span.startedAt);
  if (span.finishedAt) return Date.parse(span.finishedAt);
  return start + (span.durationMs ?? 0);
}

type RowMeta = {
  readonly step: number;
  readonly spans: readonly TraceSpan[];
  readonly kind: SpanKind | "step";
  readonly status: TraceSpan["status"];
  readonly tokens: number;
  readonly durationMs: number | undefined;
};

const spanTokens = (span: TraceSpan) => (span.tokensIn ?? 0) + (span.tokensOut ?? 0);
const GRID = "grid grid-cols-[minmax(0,13rem)_6rem_4rem_minmax(0,1fr)] items-center";

/**
 * Groups spans by step: a step with one span is a single row, a step with several becomes an
 * expandable parent spanning all of them. Values are `step:N` for parents and `span:ID` for spans.
 */
function buildItems(rows: readonly TraceSpan[], t0: number) {
  const meta = new Map<string, RowMeta>();
  const items: WaterfallData = [];
  const byStep = new Map<number, TraceSpan[]>();
  for (const row of rows) {
    const group = byStep.get(row.stepIndex);
    if (group) group.push(row);
    else byStep.set(row.stepIndex, [row]);
  }
  const toItem = (span: TraceSpan): WaterfallDataItem => {
    const start = Date.parse(span.startedAt);
    const relative = Number.isFinite(start) ? start - t0 : 0;
    const value = `span:${span.id}`;
    meta.set(value, {
      step: span.stepIndex,
      spans: [span],
      kind: span.kind,
      status: span.status,
      tokens: spanTokens(span),
      durationMs: span.durationMs,
    });
    return { value, label: span.label, start: relative, duration: Math.max(0, spanEnd(span) - (Number.isFinite(start) ? start : t0)) };
  };
  for (const [step, spans] of byStep) {
    if (spans.length === 1) {
      items.push(toItem(spans[0]!));
      continue;
    }
    const children = spans.map(toItem);
    const start = Math.min(...children.map((child) => child.start));
    const end = Math.max(...children.map((child) => child.start + child.duration));
    const value = `step:${step}`;
    const failed = spans.some((span) => span.status === "failed");
    const running = spans.some((span) => span.status === "running");
    meta.set(value, {
      step,
      spans,
      kind: "step",
      status: failed ? "failed" : running ? "running" : spans[spans.length - 1]!.status,
      tokens: spans.reduce((sum, span) => sum + spanTokens(span), 0),
      durationMs: end - start,
    });
    items.push({ value, label: `Step ${step} · ${spans.length} spans`, start, duration: end - start, children });
  }
  return { items, meta };
}

export function Waterfall({
  trace,
  selectedStep,
  onSelectStep,
  onFork,
}: {
  readonly trace: TraceRecord;
  readonly selectedStep: number | null;
  readonly onSelectStep: (step: number) => void;
  readonly onFork: (step: number) => void;
}) {
  const [hidden, setHidden] = useState<ReadonlySet<SpanKind>>(new Set<SpanKind>(["turn"]));
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [pickedValue, setPickedValue] = useState<string | null>(null);

  const allRows = useMemo(() => rowsFor(trace), [trace]);
  const kindsPresent = useMemo(() => new Set(allRows.map((row) => row.kind)), [allRows]);
  const rows = useMemo(
    () =>
      allRows
        .filter((row) => !hidden.has(row.kind))
        .slice()
        .sort((a, b) => a.stepIndex - b.stepIndex || Date.parse(a.startedAt) - Date.parse(b.startedAt)),
    [allRows, hidden],
  );

  const { t0, span } = useMemo(() => {
    const starts = allRows.map((row) => Date.parse(row.startedAt)).filter(Number.isFinite);
    const ends = allRows.map(spanEnd).filter(Number.isFinite);
    const min = starts.length ? Math.min(...starts) : Date.parse(trace.createdAt);
    const max = ends.length ? Math.max(...ends) : min + Math.max(trace.totalDurationMs, 1);
    return { t0: min, span: Math.max(1, max - min) };
  }, [allRows, trace.createdAt, trace.totalDurationMs]);

  const { items, meta } = useMemo(() => buildItems(rows, t0), [rows, t0]);
  const branchValues = useMemo(() => items.filter((item) => item.children).map((item) => item.value), [items]);
  const expanded = useMemo(() => branchValues.filter((value) => !collapsed.has(value)), [branchValues, collapsed]);
  const visible = useMemo(() => visibleWaterfallRows(items, expanded), [items, expanded]);
  const maxTokens = useMemo(() => Math.max(1, ...[...meta.values()].map((row) => row.tokens)), [meta]);

  // The token curve can select a step too; follow it unless the picked row already belongs to that step.
  const value = useMemo(() => {
    if (selectedStep === null) return null;
    if (pickedValue && meta.get(pickedValue)?.step === selectedStep) return pickedValue;
    return items.find((item) => meta.get(item.value)?.step === selectedStep)?.value ?? null;
  }, [selectedStep, pickedValue, meta, items]);

  const stepCalls = useMemo(
    () => (selectedStep === null ? [] : trace.toolCalls.filter((call) => call.stepIndex === selectedStep)),
    [trace.toolCalls, selectedStep],
  );
  const stepSpans = useMemo(
    () => (selectedStep === null ? [] : allRows.filter((row) => row.stepIndex === selectedStep)),
    [allRows, selectedStep],
  );

  function toggle(kind: SpanKind) {
    setHidden((previous) => {
      const next = new Set(previous);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      return next;
    });
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {FILTERABLE.filter((kind) => kindsPresent.has(kind)).map((kind) => {
          const on = !hidden.has(kind);
          return (
            <button
              key={kind}
              type="button"
              aria-pressed={on}
              onClick={() => toggle(kind)}
              className={cx(
                "rounded border px-1.5 py-px font-mono text-[10px] uppercase tracking-wide transition-opacity",
                KIND_STYLES[kind].chip,
                on ? "opacity-100" : "opacity-35 line-through",
              )}
            >
              {KIND_STYLES[kind].label}
            </button>
          );
        })}
        <span className="ml-auto font-mono text-[10px] text-ink-faint">
          {rows.length} spans · {formatDuration(span)} window
        </span>
      </div>

      <div className="max-h-[300px] overflow-y-auto rounded-md border border-hairline">
        {items.length === 0 ? (
          <p className="px-3 py-6 text-center font-mono text-xs text-ink-faint">No spans match the current filter.</p>
        ) : (
          <UiWaterfall
            aria-label={`Steps of ${trace.title}`}
            items={items}
            range={[0, span]}
            value={value}
            onValueChange={(next) => {
              setPickedValue(next);
              const row = next === null ? undefined : meta.get(next);
              if (row) onSelectStep(row.step);
            }}
            expanded={expanded}
            onExpandedChange={(next) => setCollapsed(new Set(branchValues.filter((branch) => !next.includes(branch))))}
            format={(ms) => formatDuration(ms)}
            className="block min-w-[520px]"
          >
            <WaterfallHeaderRow
              className={cx(GRID, "sticky top-0 z-10 border-b border-hairline bg-canvas px-2 py-1 font-mono text-[9px] uppercase tracking-wider text-ink-faint")}
            >
              <WaterfallColumnHeader>span</WaterfallColumnHeader>
              <WaterfallColumnHeader>tokens</WaterfallColumnHeader>
              <WaterfallColumnHeader className="text-right">dur</WaterfallColumnHeader>
              <WaterfallColumnHeader aria-label="Timeline" className="pl-3">
                <WaterfallAxis maxTicks={5} className="relative block h-3">
                  {({ ticks }) =>
                    ticks.map((tick) => (
                      <WaterfallTick
                        key={tick.time}
                        time={tick.time}
                        className="absolute top-0 -translate-x-1/2 whitespace-nowrap first:translate-x-0 normal-case tracking-normal"
                        style={{ insetInlineStart: "var(--waterfall-tick)" }}
                      >
                        {tick.label}
                      </WaterfallTick>
                    ))
                  }
                </WaterfallAxis>
              </WaterfallColumnHeader>
            </WaterfallHeaderRow>
            {visible.map(({ item }) => {
              const row = meta.get(item.value)!;
              const kindStyle = row.kind === "step" ? undefined : KIND_STYLES[row.kind];
              return (
                <WaterfallRow
                  key={item.value}
                  value={item.value}
                  className={cx(
                    GRID,
                    "cursor-default border-b border-hairline/60 px-2 py-1 outline-none transition-colors last:border-b-0",
                    "hover:bg-raised data-selected:bg-brand-soft focus-visible:bg-raised focus-visible:ring-1 focus-visible:ring-brand/60",
                  )}
                >
                  <WaterfallRowHeader className="flex min-w-0 items-center gap-1.5 pr-2 pl-[calc((var(--waterfall-level)-1)*0.9rem)] text-left font-normal">
                    {item.children ? (
                      <WaterfallIndicator className="flex size-4 shrink-0 items-center justify-center rounded text-ink-faint hover:text-ink data-expanded:[&>svg]:rotate-90">
                        <ChevronRight className="size-3 transition-transform" aria-hidden />
                      </WaterfallIndicator>
                    ) : (
                      <span className="tabular w-4 shrink-0 text-center font-mono text-[9px] text-ink-faint">{row.step}</span>
                    )}
                    <span className={cx("size-1.5 shrink-0 rounded-full", STATUS_STYLES[row.status].dot)} />
                    <span className="truncate font-mono text-[11px] text-ink">{item.label}</span>
                  </WaterfallRowHeader>
                  <WaterfallCell className="flex items-center gap-1.5 pr-2 outline-none focus-visible:ring-1 focus-visible:ring-brand/60">
                    <span className="relative h-1.5 flex-1 overflow-hidden rounded-full bg-hairline">
                      <span
                        className="absolute inset-y-0 left-0 rounded-full bg-violet-500/80"
                        style={{ width: `${(row.tokens / maxTokens) * 100}%` }}
                      />
                    </span>
                    <span className="tabular w-9 text-right font-mono text-[10px] text-ink-muted">
                      {row.tokens > 0 ? formatTokens(row.tokens) : "—"}
                    </span>
                  </WaterfallCell>
                  <WaterfallCell className="tabular text-right font-mono text-[10px] text-ink-muted outline-none focus-visible:ring-1 focus-visible:ring-brand/60">
                    {formatDuration(row.durationMs)}
                  </WaterfallCell>
                  <WaterfallBar className="relative ml-3 h-3.5 outline-none focus-visible:ring-1 focus-visible:ring-brand/60">
                    <span
                      className={cx(
                        "absolute top-0.5 h-2.5 rounded-sm",
                        kindStyle?.bar ?? "bg-zinc-500",
                        row.status === "failed" && "ring-1 ring-rose-400",
                      )}
                      style={{ insetInlineStart: "var(--waterfall-start)", width: "max(3px, var(--waterfall-size))" }}
                    />
                  </WaterfallBar>
                </WaterfallRow>
              );
            })}
          </UiWaterfall>
        )}
      </div>

      {selectedStep !== null ? (
        <StepDetail
          step={selectedStep}
          spans={stepSpans}
          calls={stepCalls}
          onFork={() => onFork(selectedStep)}
          isFork={trace.fork !== undefined}
        />
      ) : (
        <p className="font-mono text-[11px] text-ink-faint">
          Select a span (arrow keys + Enter work too) or a point on the curve to inspect a step and fork from it.
        </p>
      )}
    </div>
  );
}

function StepDetail({
  step,
  spans,
  calls,
  onFork,
  isFork,
}: {
  readonly step: number;
  readonly spans: readonly TraceSpan[];
  readonly calls: readonly TraceToolCall[];
  readonly onFork: () => void;
  readonly isFork: boolean;
}) {
  const model = spans.find((span) => span.kind === "model");
  return (
    <div className="rounded-md border border-hairline-strong bg-canvas">
      <div className="flex items-center justify-between gap-2 border-b border-hairline px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="font-mono text-xs text-ink">Step {step}</span>
          {spans.slice(0, 4).map((span) => (
            <Badge key={span.id} className={KIND_STYLES[span.kind].chip}>
              {span.kind}
            </Badge>
          ))}
          {model?.model ? <span className="truncate font-mono text-[10px] text-ink-faint">{model.model}</span> : null}
          {model?.tokensIn !== undefined ? (
            <span className="tabular font-mono text-[10px] text-ink-faint">
              {formatTokens(model.tokensIn)}→{formatTokens(model.tokensOut ?? 0)} tok
            </span>
          ) : null}
        </div>
        <Button size="sm" variant="primary" icon={<GitBranch className="size-3.5" />} onClick={onFork}>
          Fork from Step {step}
        </Button>
      </div>
      <div className="max-h-[220px] space-y-2 overflow-y-auto px-3 py-2">
        {calls.length === 0 ? (
          <p className="font-mono text-[11px] text-ink-faint">
            No tool call at this step{isFork ? " in this fork" : ""}. Forking here replays from the model decision with
            optional steering or a different model.
          </p>
        ) : (
          calls.map((call) => (
            <div key={call.callId} className="space-y-1">
              <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                {call.isSubagent ? <Bot className="size-3 text-cyan-300" /> : null}
                <span className="text-ink">{call.name}</span>
                <span className={STATUS_STYLES[call.status].text}>{call.status}</span>
                <span className="text-ink-faint">{formatDuration(call.durationMs)}</span>
                {call.isCodeMode ? <Badge className="border-emerald-500/40 text-emerald-300">code-mode</Badge> : null}
                {call.bytesSavedInVm ? (
                  <Badge className="border-emerald-500/40 text-emerald-300">
                    {formatBytes(call.bytesSavedInVm)} kept in QuickJS VM
                  </Badge>
                ) : null}
                {call.bytesInContext !== undefined ? (
                  <span className="text-ink-faint">{formatBytes(call.bytesInContext)} in context</span>
                ) : null}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <pre className="max-h-28 overflow-auto rounded bg-surface p-1.5 font-mono text-[10px] text-ink-muted">
                  {prettyJson(call.input) || "—"}
                </pre>
                <pre
                  className={cx(
                    "max-h-28 overflow-auto rounded bg-surface p-1.5 font-mono text-[10px]",
                    call.error ? "text-rose-300" : "text-ink-muted",
                  )}
                >
                  {call.error ?? (prettyJson(call.output) || "—")}
                </pre>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
