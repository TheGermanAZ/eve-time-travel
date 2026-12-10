"use client";

import type { TraceRecord } from "eve-time-travel/contracts";
import { useMemo, useState } from "react";
import { cx, formatBytes, formatTokens } from "../_lib/format";
import { CONTEXT_BUDGET_TOKENS } from "../_lib/gen-ui";

const W = 420;
const H = 210;
const PAD = { top: 14, right: 12, bottom: 30, left: 44 };
const C = { teal: "#0F766E", orange: "#C84317", olive: "#365E3B", ruby: "#BE123C", hair: "#CFCBC0", sheet: "#FAF9F5", ink2: "#4A4B45" };

/** Cumulative context tokens per step, with Code Mode's VM savings beside it. */
export function TokenCurve({
  trace,
  selectedStep,
  onSelectStep,
}: {
  readonly trace: TraceRecord;
  readonly selectedStep: number | null;
  readonly onSelectStep: (step: number) => void;
}) {
  const [hover, setHover] = useState<number | null>(null);

  const model = useMemo(() => {
    const series = [...trace.tokenSeries].sort((a, b) => a.stepIndex - b.stepIndex);
    const savedByStep = new Map<number, number>();
    let inContextBytes = 0;
    for (const call of trace.toolCalls) {
      if (call.bytesSavedInVm && call.bytesSavedInVm > 0) {
        savedByStep.set(call.stepIndex, (savedByStep.get(call.stepIndex) ?? 0) + call.bytesSavedInVm);
      }
      if (call.isCodeMode && call.bytesInContext) inContextBytes += call.bytesInContext;
    }
    const peak = Math.max(1, ...series.map((p) => p.cumulativeTokens));
    // Show the budget line only when the run comes near it; otherwise it flattens the curve.
    const showBudget = peak >= CONTEXT_BUDGET_TOKENS * 0.4;
    const yMax = Math.max(peak, showBudget ? CONTEXT_BUDGET_TOKENS : 0) * 1.08;
    const maxStep = Math.max(1, ...series.map((p) => p.inputTokens + p.outputTokens));
    const innerW = W - PAD.left - PAD.right;
    const innerH = H - PAD.top - PAD.bottom;
    const n = series.length;
    const x = (i: number) => PAD.left + (n <= 1 ? innerW / 2 : (i / (n - 1)) * innerW);
    const y = (v: number) => PAD.top + innerH - (v / yMax) * innerH;
    const barW = Math.max(4, Math.min(14, (innerW / Math.max(n, 1)) * 0.45));
    const barH = (v: number) => (v / maxStep) * innerH * 0.5;
    const line = series.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)} ${y(p.cumulativeTokens).toFixed(1)}`).join(" ");
    const area = n > 0 ? `${line} L${x(n - 1).toFixed(1)} ${PAD.top + innerH} L${x(0).toFixed(1)} ${PAD.top + innerH}Z` : "";
    const ticks = [0, 0.5, 1].map((t) => Math.round(yMax * t * 0.92));
    const totalSaved = [...savedByStep.values()].reduce((sum, v) => sum + v, 0);
    return { series, savedByStep, totalSaved, inContextBytes, x, y, barW, barH, line, area, ticks, innerH, showBudget, peak };
  }, [trace]);

  if (model.series.length === 0) {
    return (
      <div className="flex h-44 items-center justify-center rounded-xl border border-dashed border-rule font-mono text-[13px] text-ink-muted">
        No token samples recorded for this trace.
      </div>
    );
  }

  const active = hover ?? selectedStep;
  const activePoint = model.series.find((p) => p.stepIndex === active);
  const baseline = PAD.top + model.innerH;
  const savedTotal = model.totalSaved || trace.codeModeSavedBytes;
  const rawBytes = savedTotal + model.inContextBytes;
  const keptShare = rawBytes > 0 ? model.inContextBytes / rawBytes : 0;

  return (
    <div>
      <h3 className="text-[15px] font-semibold">Context across the run</h3>
      <p className="mt-0.5 max-w-[70ch] text-[13.5px] text-ink-muted">
        Context tokens after each step on {trace.sessionId}. Select a point to move the dial.
      </p>
      <div className="mt-3 grid grid-cols-1 gap-4 sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <div className="min-w-0">
          <svg
            viewBox={`0 0 ${W} ${H}`}
            className="block h-auto w-full select-none"
            role="img"
            aria-label={`Cumulative context tokens across ${model.series.length} steps, peaking at ${formatTokens(model.peak)}`}
            onMouseLeave={() => setHover(null)}
          >
            {model.ticks.map((v) => (
              <g key={v}>
                <line x1={PAD.left} x2={W - PAD.right} y1={model.y(v)} y2={model.y(v)} stroke={C.hair} />
                <text x={PAD.left - 6} y={model.y(v) + 3.5} textAnchor="end" fill={C.ink2} fontSize={10.5} className="font-mono">
                  {formatTokens(v)}
                </text>
              </g>
            ))}
            {model.showBudget ? (
              <g>
                <line
                  x1={PAD.left}
                  x2={W - PAD.right}
                  y1={model.y(CONTEXT_BUDGET_TOKENS)}
                  y2={model.y(CONTEXT_BUDGET_TOKENS)}
                  stroke={C.ruby}
                  strokeWidth={1.2}
                  strokeDasharray="5 4"
                />
                <text x={W - PAD.right} y={model.y(CONTEXT_BUDGET_TOKENS) - 5} textAnchor="end" fill={C.ruby} fontSize={10.5} className="font-mono">
                  {formatTokens(CONTEXT_BUDGET_TOKENS)} context budget
                </text>
              </g>
            ) : null}
            {model.series.map((p, i) => {
              const h = model.barH(p.inputTokens + p.outputTokens);
              const saved = model.savedByStep.get(p.stepIndex);
              return (
                <g key={p.stepIndex}>
                  <rect x={model.x(i) - model.barW / 2} y={baseline - h} width={model.barW} height={h} rx={2} fill={saved ? C.olive : C.hair} opacity={saved ? 0.55 : 1} />
                  <text
                    x={model.x(i)}
                    y={H - 10}
                    textAnchor="middle"
                    fill={C.ink2}
                    fontSize={10.5}
                    fontWeight={active === p.stepIndex ? 600 : 400}
                    className="font-mono"
                  >
                    {p.stepIndex}
                  </text>
                </g>
              );
            })}
            <path d={model.area} fill={C.teal} fillOpacity={0.08} />
            <path d={model.line} fill="none" stroke={C.teal} strokeWidth={2.5} strokeLinejoin="round" />
            {selectedStep !== null && model.series.some((p) => p.stepIndex === selectedStep) ? (
              <line
                x1={model.x(model.series.findIndex((p) => p.stepIndex === selectedStep))}
                x2={model.x(model.series.findIndex((p) => p.stepIndex === selectedStep))}
                y1={PAD.top}
                y2={baseline}
                stroke={C.orange}
                strokeWidth={1.2}
              />
            ) : null}
            {model.series.map((p, i) => {
              const on = p.stepIndex === selectedStep;
              const left = i === 0 ? PAD.left : (model.x(i - 1) + model.x(i)) / 2;
              const right = i === model.series.length - 1 ? W - PAD.right : (model.x(i) + model.x(i + 1)) / 2;
              return (
                <g
                  key={p.stepIndex}
                  className="cursor-pointer"
                  onMouseEnter={() => setHover(p.stepIndex)}
                  onClick={() => onSelectStep(p.stepIndex)}
                >
                  <rect x={left} y={PAD.top} width={Math.max(1, right - left)} height={model.innerH} fill="transparent" />
                  <circle
                    cx={model.x(i)}
                    cy={model.y(p.cumulativeTokens)}
                    r={on ? 5.5 : 3.5}
                    fill={on ? C.orange : C.teal}
                    stroke={C.sheet}
                    strokeWidth={1.5}
                  />
                  <title>{`Step ${p.stepIndex}, ${p.label}: ${formatTokens(p.cumulativeTokens)} tokens in context`}</title>
                </g>
              );
            })}
          </svg>
          <div className="mt-1.5 flex flex-wrap gap-x-3.5 gap-y-1 text-[12.5px] text-ink-muted">
            <span className="inline-flex items-center gap-1.5">
              <svg width="18" height="8" aria-hidden>
                <path d="M1 4h16" stroke={C.teal} strokeWidth="2.5" />
              </svg>
              Context, peak {formatTokens(model.peak)}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <svg width="10" height="10" aria-hidden>
                <rect width="10" height="10" rx="2" fill={C.hair} />
              </svg>
              Tokens per step
            </span>
            {model.savedByStep.size > 0 ? (
              <span className="inline-flex items-center gap-1.5">
                <svg width="10" height="10" aria-hidden>
                  <rect width="10" height="10" rx="2" fill={C.olive} opacity="0.55" />
                </svg>
                Code Mode step
              </span>
            ) : null}
          </div>
          <p className="tabular mt-1 min-h-5 font-mono text-[12.5px] text-ink">
            {activePoint
              ? `Step ${activePoint.stepIndex}, ${activePoint.label}: in ${formatTokens(activePoint.inputTokens)}, out ${formatTokens(activePoint.outputTokens)}, total ${formatTokens(activePoint.cumulativeTokens)}`
              : null}
          </p>
        </div>

        <div className="min-w-0">
          <h4 className="mb-2 text-[13.5px] font-semibold">Code Mode savings</h4>
          {savedTotal > 0 ? (
            <>
              <div className="grid grid-cols-[6.5em_minmax(0,1fr)] items-center gap-x-2 gap-y-1 text-[12.5px]">
                {rawBytes > savedTotal ? (
                  <>
                    <span>Raw payload</span>
                    <Track width={1} color={C.ruby} />
                    <span className="col-start-2 mb-1.5 font-mono">{formatBytes(rawBytes)}</span>
                    <span>Into context</span>
                    <Track width={keptShare} color={C.olive} />
                    <span className="col-start-2 mb-1.5 font-mono">{formatBytes(model.inContextBytes)}</span>
                  </>
                ) : (
                  <>
                    <span>Kept in VM</span>
                    <Track width={1} color={C.olive} />
                    <span className="col-start-2 mb-1.5 font-mono">{formatBytes(savedTotal)}</span>
                  </>
                )}
              </div>
              <p className="mt-1.5 font-mono text-[26px] font-semibold tracking-tight text-olive">
                {rawBytes > savedTotal ? `${Math.round((1 - keptShare) * 100)}% smaller` : formatBytes(savedTotal)}
              </p>
              <p className="text-[12.5px] text-ink-muted">
                QuickJS filtered the payload in a sandbox, so {formatBytes(savedTotal)} never reached the model.
              </p>
            </>
          ) : (
            <p className="text-[12.5px] text-ink-muted">
              No Code Mode step on this run. The context-bloat scenario shows how much the QuickJS VM keeps out of
              context.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function Track({ width, color }: { readonly width: number; readonly color: string }) {
  return (
    <span className="block h-4 overflow-hidden rounded border border-hair bg-stage">
      <span
        className={cx("tt-tokbar-fill block h-full rounded-[3px]")}
        style={{ width: `${Math.max(2, width * 100).toFixed(1)}%`, background: color }}
      />
    </span>
  );
}
