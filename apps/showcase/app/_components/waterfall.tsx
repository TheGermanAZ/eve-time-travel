"use client";

import type { SpanKind, TraceRecord, TraceSpan, TraceToolCall } from "eve-time-travel/contracts";
import { Bot, GitBranch } from "lucide-react";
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

      <div className="overflow-hidden rounded-md border border-hairline">
        <div className="grid grid-cols-[2.25rem_minmax(0,11rem)_minmax(0,1fr)_4.5rem] border-b border-hairline bg-canvas px-2 py-1 font-mono text-[9px] uppercase tracking-wider text-ink-faint">
          <span>step</span>
          <span>span</span>
          <span>timeline</span>
          <span className="text-right">dur</span>
        </div>
        <ul className="max-h-[260px] overflow-y-auto">
          {rows.length === 0 ? (
            <li className="px-3 py-6 text-center font-mono text-xs text-ink-faint">No spans match the current filter.</li>
          ) : (
            rows.map((row) => {
              const start = Date.parse(row.startedAt);
              const left = Number.isFinite(start) ? ((start - t0) / span) * 100 : 0;
              const width = Math.max(0.8, (((row.durationMs ?? spanEnd(row) - start) || 0) / span) * 100);
              const selected = row.stepIndex === selectedStep;
              return (
                <li key={row.id}>
                  <button
                    type="button"
                    onClick={() => onSelectStep(row.stepIndex)}
                    className={cx(
                      "grid w-full grid-cols-[2.25rem_minmax(0,11rem)_minmax(0,1fr)_4.5rem] items-center gap-0 border-b border-hairline/60 px-2 py-1 text-left transition-colors last:border-b-0",
                      selected ? "bg-accent-soft" : "hover:bg-raised",
                    )}
                  >
                    <span className="tabular font-mono text-[10px] text-ink-faint">{row.stepIndex}</span>
                    <span className="flex min-w-0 items-center gap-1.5 pr-2">
                      <span className={cx("size-1.5 shrink-0 rounded-full", STATUS_STYLES[row.status].dot)} />
                      <span className="truncate font-mono text-[11px] text-ink">{row.label}</span>
                    </span>
                    <span className="relative h-3.5">
                      <span
                        className={cx("absolute top-0.5 h-2.5 rounded-sm", KIND_STYLES[row.kind].bar, row.status === "failed" && "ring-1 ring-rose-400")}
                        style={{ left: `${Math.min(99, Math.max(0, left))}%`, width: `${Math.min(100 - Math.min(99, left), width)}%` }}
                      />
                    </span>
                    <span className="tabular text-right font-mono text-[10px] text-ink-muted">{formatDuration(row.durationMs)}</span>
                  </button>
                </li>
              );
            })
          )}
        </ul>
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
        <p className="font-mono text-[11px] text-ink-faint">Select a span or a point on the curve to inspect a step and fork from it.</p>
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
