"use client";

import { useRef, type KeyboardEvent, type ReactNode } from "react";
import type { StationState, StepEntry } from "../_lib/steps";

export type Track = "main" | "fork";

const C = {
  teal: "#0F766E",
  orange: "#C84317",
  orangeT: "#A8380F",
  olive: "#365E3B",
  ruby: "#BE123C",
  ink: "#1A1B18",
  ink2: "#4A4B45",
  sheet: "#FAF9F5",
  rule: "#B8B4A8",
};

const PAD_X = 40;
const MIN_W = 560;
const YM = 68;
const YF = 158;
const H = 208;

/** Draws one station in the shape its state calls for. */
function StationShape({ state, x, y, color }: { readonly state: StationState; readonly x: number; readonly y: number; readonly color: string }) {
  switch (state) {
    case "error":
      return <path d={`M${x} ${y - 11}l11 11-11 11-11-11z`} fill={C.ruby} />;
    case "override":
      return <path d={`M${x} ${y - 10}l10 10-10 10-10-10z`} fill={C.sheet} stroke={C.olive} strokeWidth={3} />;
    case "code":
      return <rect x={x - 16} y={y - 7.5} width={32} height={15} rx={7.5} fill={color} />;
    case "pending":
      return (
        <rect x={x - 8} y={y - 8} width={16} height={16} rx={2} fill={C.sheet} stroke={C.ink} strokeWidth={2} strokeDasharray="3.5 2.5" />
      );
    case "running":
      return <circle className="tt-pulse" cx={x} cy={y} r={8} fill={C.orange} />;
    case "skipped":
      return <circle cx={x} cy={y} r={6} fill={C.sheet} stroke={C.ink2} strokeWidth={1.5} strokeDasharray="2 2" />;
    case "incomplete":
      return <circle cx={x} cy={y} r={8} fill={C.sheet} stroke={C.ruby} strokeWidth={3} />;
    case "completed":
      return (
        <>
          <circle cx={x} cy={y} r={10} fill={color} />
          <path
            d={`M${x - 4.5} ${y}l3 3 6-6.5`}
            fill="none"
            stroke={C.sheet}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      );
    case "ok":
      return <circle cx={x} cy={y} r={8} fill={color} />;
  }
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, Math.max(1, max - 1))}…`;
}

/**
 * The run map: the base trace as a teal main line, and the fork as an olive track that leaves it
 * at the branch step. Stations are shape-coded by state and selectable by click or keyboard
 * (arrows move along a track, up and down switch tracks).
 */
export function RailMap({
  mainSteps,
  forkSteps,
  branchStep,
  ghostBranchStep,
  mainLabel,
  forkLabel,
  activeTrack,
  selectedStep,
  onPick,
}: {
  readonly mainSteps: readonly StepEntry[];
  readonly forkSteps: readonly StepEntry[] | null;
  /** Where the fork leaves the main line, when there is a fork. */
  readonly branchStep: number | null;
  /** Where a fork would branch if one were created (the selected step). */
  readonly ghostBranchStep: number | null;
  readonly mainLabel: string;
  readonly forkLabel: string | null;
  readonly activeTrack: Track;
  readonly selectedStep: number | null;
  readonly onPick: (track: Track, stepIndex: number) => void;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const hasFork = forkSteps !== null && branchStep !== null;
  const forkVisible = hasFork ? forkSteps.filter((step) => step.stepIndex >= branchStep) : [];

  const columns = [...new Set([...mainSteps.map((s) => s.stepIndex), ...forkVisible.map((s) => s.stepIndex)])].sort(
    (a, b) => a - b,
  );
  const n = columns.length;
  const spacing = n <= 1 ? 0 : Math.max(88, (MIN_W - PAD_X * 2) / (n - 1));
  const W = Math.max(MIN_W, PAD_X * 2 + (n - 1) * spacing);
  const colOf = new Map(columns.map((stepIndex, col) => [stepIndex, col]));
  const xOf = (stepIndex: number) => PAD_X + (colOf.get(stepIndex) ?? 0) * spacing + (n <= 1 ? (W - PAD_X * 2) / 2 : 0);
  const maxChars = Math.max(6, Math.floor((spacing || 140) / 7.8));

  const onFork = activeTrack === "fork" && hasFork;
  const firstX = n > 0 ? xOf(columns[0]!) : PAD_X;
  const lastX = n > 0 ? xOf(columns[n - 1]!) : W - PAD_X;

  const branchAt = hasFork ? branchStep : ghostBranchStep;
  const branchCol = branchAt !== null ? (colOf.get(branchAt) ?? null) : null;
  const branchX = branchAt !== null && branchCol !== null ? xOf(branchAt) : null;
  const prevX =
    branchCol !== null && branchCol > 0
      ? xOf(columns[branchCol - 1]!)
      : branchX !== null
        ? branchX - Math.max(spacing, 90)
        : null;

  function focusStation(track: Track, stepIndex: number) {
    requestAnimationFrame(() => {
      svgRef.current
        ?.querySelector<SVGGElement>(`[data-track="${track}"][data-step="${stepIndex}"]`)
        ?.focus();
    });
  }

  function onStationKey(event: KeyboardEvent<SVGGElement>, track: Track, stepIndex: number, list: readonly StepEntry[]) {
    const at = list.findIndex((step) => step.stepIndex === stepIndex);
    let target: { track: Track; step: number } | null = null;
    if (event.key === "Enter" || event.key === " ") target = { track, step: stepIndex };
    else if (event.key === "ArrowRight" && at < list.length - 1) target = { track, step: list[at + 1]!.stepIndex };
    else if (event.key === "ArrowLeft" && at > 0) target = { track, step: list[at - 1]!.stepIndex };
    else if (event.key === "Home" && list.length > 0) target = { track, step: list[0]!.stepIndex };
    else if (event.key === "End" && list.length > 0) target = { track, step: list[list.length - 1]!.stepIndex };
    else if (event.key === "ArrowDown" && track === "main" && hasFork && forkVisible.some((s) => s.stepIndex === stepIndex))
      target = { track: "fork", step: stepIndex };
    else if (event.key === "ArrowUp" && track === "fork") target = { track: "main", step: stepIndex };
    if (!target) return;
    event.preventDefault();
    onPick(target.track, target.step);
    focusStation(target.track, target.step);
  }

  const stations: ReactNode[] = [];
  const renderTrack = (track: Track, list: readonly StepEntry[], y: number, color: string, active: (s: StepEntry) => boolean) => {
    const tabStop = list.find((step) => step.stepIndex === selectedStep && active(step)) ?? list[0];
    for (const step of list) {
      const x = xOf(step.stepIndex);
      const isActive = active(step);
      const selected = isActive && step.stepIndex === selectedStep;
      const below = track === "fork";
      stations.push(
        <g
          key={`${track}-${step.stepIndex}`}
          className="tt-station"
          role="button"
          tabIndex={step === tabStop ? 0 : -1}
          data-track={track}
          data-step={step.stepIndex}
          aria-pressed={selected}
          aria-label={`${track === "fork" ? "Fork" : "Main line"} step ${step.stepIndex}, ${step.name}, ${step.detail}`}
          opacity={isActive ? 1 : 0.45}
          onClick={() => onPick(track, step.stepIndex)}
          onKeyDown={(event) => onStationKey(event, track, step.stepIndex, list)}
        >
          <rect x={x - Math.min(44, spacing / 2 || 44)} y={y - 36} width={Math.min(88, spacing || 88)} height={72} fill="transparent" />
          <circle className="tt-station-focus" cx={x} cy={y} r={21} fill="none" stroke="none" />
          {selected ? (
            <>
              <circle cx={x} cy={y} r={17} fill="none" stroke={C.orange} strokeWidth={2.5} />
              <path d={below ? `M${x - 5} ${y + 26}h10l-5 -6z` : `M${x - 5} ${y - 26}h10l-5 6z`} fill={C.orange} />
            </>
          ) : null}
          <StationShape state={step.state} x={x} y={y} color={color} />
          <text x={x} y={below ? y + 34 : y - 46} textAnchor="middle" fill={C.ink2} fontSize={11.5} className="font-mono">
            step {step.stepIndex}
          </text>
          <text
            x={x}
            y={below ? y + 48 : y - 32}
            textAnchor="middle"
            fill={below ? C.olive : C.ink}
            fontSize={12.5}
            fontWeight={selected ? 600 : 400}
            className="font-mono"
          >
            {truncate(step.name, maxChars)}
          </text>
          <title>{`${step.name}: ${step.detail}`}</title>
        </g>,
      );
    }
  };

  renderTrack("main", mainSteps, YM, C.teal, (step) => !onFork || (branchStep !== null && step.stepIndex < branchStep));
  if (hasFork) renderTrack("fork", forkVisible, YF, C.olive, () => onFork);

  const forkEndX = forkVisible.length > 0 ? xOf(forkVisible[forkVisible.length - 1]!.stepIndex) : lastX;
  const curve =
    branchX !== null && prevX !== null
      ? `M${prevX + 18} ${YM} C${prevX + 50} ${YM} ${branchX - 50} ${YF} ${branchX - 18} ${YF}`
      : null;

  return (
    <div className="overflow-x-auto">
      <svg
        ref={svgRef}
        viewBox={`0 0 ${W} ${H}`}
        className="block h-auto w-full overflow-visible"
        style={W > MIN_W ? { minWidth: `${Math.round(W * 0.82)}px` } : undefined}
        role="group"
        aria-label={
          hasFork
            ? `Main line ${mainLabel} with fork ${forkLabel} branching at step ${branchStep}`
            : `Main line ${mainLabel}, ${mainSteps.length} steps`
        }
      >
        <g aria-hidden>
          {n > 0 ? (
            <>
              <line x1={firstX - 16} y1={YM} x2={lastX + 16} y2={YM} stroke={C.teal} strokeWidth={6} strokeLinecap="round" opacity={onFork ? 0.4 : 1} />
              <line x1={firstX - 16} y1={YM} x2={lastX + 16} y2={YM} stroke={C.sheet} strokeWidth={1.2} strokeDasharray="1 9" opacity={onFork ? 0.4 : 1} />
            </>
          ) : null}
          {hasFork && curve && branchX !== null ? (
            <>
              <path d={curve} fill="none" stroke={C.orange} strokeWidth={6} strokeLinecap="round" />
              <line x1={branchX - 18} y1={YF} x2={forkEndX + 16} y2={YF} stroke={C.olive} strokeWidth={6} strokeLinecap="round" opacity={onFork ? 1 : 0.55} />
              <text x={branchX + 22} y={YM + 50} fill={C.orangeT} fontSize={12.5} className="font-mono">
                switch at step {branchStep}
              </text>
            </>
          ) : null}
          {!hasFork && curve && branchX !== null ? (
            <>
              <path d={curve} fill="none" stroke={C.rule} strokeWidth={2} strokeDasharray="5 5" />
              <line x1={branchX - 18} y1={YF} x2={lastX + 16} y2={YF} stroke={C.rule} strokeWidth={2} strokeDasharray="5 5" />
              {mainSteps
                .filter((step) => step.stepIndex >= (branchAt ?? 0))
                .map((step) => (
                  <circle key={step.stepIndex} cx={xOf(step.stepIndex)} cy={YF} r={4.5} fill={C.sheet} stroke={C.rule} strokeWidth={1.5} />
                ))}
              <text x={branchX + 14} y={YF + 32} fill={C.ink2} fontSize={12.5} className="font-mono">
                No fork yet: one would leave here at step {branchAt}
              </text>
            </>
          ) : null}
        </g>
        <g>{stations}</g>
      </svg>
    </div>
  );
}

/** The map's shape legend. */
export function RailLegend() {
  return (
    <div className="flex flex-wrap gap-x-3.5 gap-y-1 text-[12.5px] text-ink-muted" aria-label="Legend">
      <span className="inline-flex items-center gap-1.5">
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
          <circle cx="7" cy="7" r="5.5" fill={C.teal} />
        </svg>
        Ok
      </span>
      <span className="inline-flex items-center gap-1.5">
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
          <path d="M7 1.2 12.8 7 7 12.8 1.2 7z" fill={C.ruby} />
        </svg>
        Failure
      </span>
      <span className="inline-flex items-center gap-1.5">
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
          <path d="M7 1.8 12.2 7 7 12.2 1.8 7z" fill={C.sheet} stroke={C.olive} strokeWidth="2" />
        </svg>
        Override
      </span>
      <span className="inline-flex items-center gap-1.5">
        <svg width="20" height="14" viewBox="0 0 20 14" aria-hidden>
          <rect x="1" y="2.5" width="18" height="9" rx="4.5" fill={C.teal} />
        </svg>
        Code Mode
      </span>
      <span className="inline-flex items-center gap-1.5">
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
          <rect x="2" y="2" width="10" height="10" rx="1.5" fill={C.sheet} stroke={C.ink} strokeWidth="1.5" strokeDasharray="2.5 2" />
        </svg>
        Waiting
      </span>
      <span className="inline-flex items-center gap-1.5">
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
          <circle cx="7" cy="7" r="5" fill={C.sheet} stroke={C.ruby} strokeWidth="2" />
        </svg>
        Incomplete
      </span>
    </div>
  );
}
