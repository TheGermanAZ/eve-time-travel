"use client";

import type { TraceRecord } from "eve-time-travel/contracts";
import { useMemo, useState } from "react";
import { cx, formatBytes, formatTokens } from "../_lib/format";

const W = 640;
const H = 176;
const PAD = { top: 14, right: 14, bottom: 26, left: 46 };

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
    for (const call of trace.toolCalls) {
      if (call.bytesSavedInVm && call.bytesSavedInVm > 0) {
        savedByStep.set(call.stepIndex, (savedByStep.get(call.stepIndex) ?? 0) + call.bytesSavedInVm);
      }
    }
    const maxCumulative = Math.max(1, ...series.map((p) => p.cumulativeTokens));
    const maxStepTokens = Math.max(1, ...series.map((p) => p.inputTokens + p.outputTokens));
    const innerW = W - PAD.left - PAD.right;
    const innerH = H - PAD.top - PAD.bottom;
    const n = series.length;
    const x = (i: number) => PAD.left + (n <= 1 ? innerW / 2 : (i / (n - 1)) * innerW);
    const y = (v: number) => PAD.top + innerH - (v / maxCumulative) * innerH;
    const barW = Math.max(4, Math.min(22, (innerW / Math.max(n, 1)) * 0.5));
    const barScale = (v: number) => (v / maxStepTokens) * innerH * 0.55;
    const linePath = series.map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.cumulativeTokens).toFixed(1)}`).join(" ");
    const areaPath =
      n > 0 ? `${linePath} L${x(n - 1).toFixed(1)},${PAD.top + innerH} L${x(0).toFixed(1)},${PAD.top + innerH} Z` : "";
    const ticks = [0, 0.5, 1].map((t) => ({ v: Math.round(maxCumulative * t), y: y(maxCumulative * t) }));
    return { series, savedByStep, x, y, barW, barScale, linePath, areaPath, ticks, innerH };
  }, [trace]);

  if (model.series.length === 0) {
    return (
      <div className="flex h-[176px] items-center justify-center rounded-md border border-dashed border-hairline font-mono text-xs text-ink-faint">
        No token samples recorded for this trace.
      </div>
    );
  }

  const active = hover ?? selectedStep;
  const activePoint = model.series.find((p) => p.stepIndex === active);
  const baseline = PAD.top + model.innerH;

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-auto w-full select-none"
        role="img"
        aria-label={`Context token curve across ${model.series.length} steps`}
        onMouseLeave={() => setHover(null)}
      >
        <defs>
          <linearGradient id="tt-area" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#0070f3" stopOpacity="0.35" />
            <stop offset="100%" stopColor="#0070f3" stopOpacity="0" />
          </linearGradient>
        </defs>

        {model.ticks.map((tick) => (
          <g key={tick.v}>
            <line x1={PAD.left} x2={W - PAD.right} y1={tick.y} y2={tick.y} stroke="#1f1f1f" strokeDasharray="2 4" />
            <text x={PAD.left - 8} y={tick.y + 3} textAnchor="end" className="fill-[#6b6b6b] font-mono text-[9px]">
              {formatTokens(tick.v)}
            </text>
          </g>
        ))}

        {model.series.map((p, i) => {
          const cx0 = model.x(i);
          const inH = model.barScale(p.inputTokens);
          const outH = model.barScale(p.outputTokens);
          const saved = model.savedByStep.get(p.stepIndex);
          const isActive = active === p.stepIndex;
          return (
            <g key={p.stepIndex}>
              <rect
                x={cx0 - model.barW / 2}
                y={baseline - inH - outH}
                width={model.barW}
                height={outH}
                rx={1}
                fill="#a78bfa"
                opacity={isActive ? 0.9 : 0.4}
              />
              <rect
                x={cx0 - model.barW / 2}
                y={baseline - inH}
                width={model.barW}
                height={inH}
                rx={1}
                fill="#38bdf8"
                opacity={isActive ? 0.8 : 0.3}
              />
              {saved ? (
                <g>
                  <line x1={cx0} x2={cx0} y1={PAD.top} y2={baseline} stroke="#10b981" strokeDasharray="3 3" opacity={0.6} />
                  <rect x={cx0 - 22} y={PAD.top - 2} width={44} height={13} rx={3} fill="#052e1f" stroke="#10b981" strokeOpacity={0.6} />
                  <text x={cx0} y={PAD.top + 7.5} textAnchor="middle" className="fill-emerald-300 font-mono text-[8px]">
                    −{formatBytes(saved)}
                  </text>
                </g>
              ) : null}
              <text x={cx0} y={H - 9} textAnchor="middle" className={cx("font-mono text-[9px]", isActive ? "fill-white" : "fill-[#6b6b6b]")}>
                {p.stepIndex}
              </text>
            </g>
          );
        })}

        <path d={model.areaPath} fill="url(#tt-area)" />
        <path d={model.linePath} fill="none" stroke="#0070f3" strokeWidth={1.75} strokeLinejoin="round" />

        {model.series.map((p, i) => (
          <circle
            key={p.stepIndex}
            cx={model.x(i)}
            cy={model.y(p.cumulativeTokens)}
            r={active === p.stepIndex ? 4.5 : 3}
            fill={active === p.stepIndex ? "#fff" : "#0a0a0a"}
            stroke="#0070f3"
            strokeWidth={1.5}
          />
        ))}

        {/* Wide invisible hit targets so each step is easy to hover and click. */}
        {model.series.map((p, i) => {
          const left = i === 0 ? PAD.left : (model.x(i - 1) + model.x(i)) / 2;
          const right = i === model.series.length - 1 ? W - PAD.right : (model.x(i) + model.x(i + 1)) / 2;
          return (
            <rect
              key={p.stepIndex}
              x={left}
              y={PAD.top}
              width={Math.max(1, right - left)}
              height={model.innerH}
              fill="transparent"
              className="cursor-pointer"
              onMouseEnter={() => setHover(p.stepIndex)}
              onClick={() => onSelectStep(p.stepIndex)}
            >
              <title>{`Step ${p.stepIndex} · ${p.label}`}</title>
            </rect>
          );
        })}
      </svg>

      <div className="mt-1 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-ink-faint">
        <div className="flex items-center gap-3">
          <Legend swatch="bg-[#0070f3]" label="cumulative context" />
          <Legend swatch="bg-sky-400/60" label="input" />
          <Legend swatch="bg-violet-400/70" label="output" />
          <Legend swatch="bg-emerald-500" label="code mode saved in VM" />
        </div>
        {activePoint ? (
          <span className="tabular text-ink-muted">
            step {activePoint.stepIndex} · {activePoint.label} · in {formatTokens(activePoint.inputTokens)} · out{" "}
            {formatTokens(activePoint.outputTokens)} · Σ {formatTokens(activePoint.cumulativeTokens)}
          </span>
        ) : (
          <span>hover a step · click to inspect</span>
        )}
      </div>
    </div>
  );
}

function Legend({ swatch, label }: { readonly swatch: string; readonly label: string }) {
  return (
    <span className="flex items-center gap-1">
      <span className={cx("inline-block size-2 rounded-sm", swatch)} />
      {label}
    </span>
  );
}
