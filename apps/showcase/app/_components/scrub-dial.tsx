"use client";

import { useCallback, useEffect, useRef, type KeyboardEvent, type PointerEvent } from "react";
import type { StepEntry } from "../_lib/steps";

const SIZE = 168;
const C = SIZE / 2;
const SWEEP = 270;

function angleFor(position: number, count: number): number {
  if (count <= 1) return 0;
  return -SWEEP / 2 + (position * SWEEP) / (count - 1);
}

function polar(angle: number, radius: number): readonly [number, number] {
  const rad = ((angle - 90) * Math.PI) / 180;
  return [C + radius * Math.cos(rad), C + radius * Math.sin(rad)];
}

/** Which numbers fit around the dial without crowding: all of them up to 12, then every k-th. */
function labelStride(count: number): number {
  return count <= 12 ? 1 : Math.ceil(count / 10);
}

const KEY_DELTA: Record<string, number> = {
  ArrowRight: 1,
  ArrowUp: 1,
  PageUp: 1,
  ArrowLeft: -1,
  ArrowDown: -1,
  PageDown: -1,
};

/**
 * A rotary scrub dial over a trace's steps. The knob's notch points at the selected position;
 * drag, wheel, arrows, Page keys, Home and End all move it. Exposed to assistive tech as a slider.
 */
export function ScrubDial({
  steps,
  position,
  onChange,
  onInteract,
  labelId,
}: {
  readonly steps: readonly StepEntry[];
  readonly position: number;
  readonly onChange: (position: number) => void;
  /** Called on any direct manipulation, so a running replay can stop. */
  readonly onInteract: () => void;
  readonly labelId: string;
}) {
  const ref = useRef<SVGSVGElement>(null);
  const dragging = useRef(false);
  const count = steps.length;
  const last = Math.max(0, count - 1);
  const latest = useRef({ position, last, onChange, onInteract });
  latest.current = { position, last, onChange, onInteract };

  const clamp = useCallback((value: number) => Math.max(0, Math.min(last, value)), [last]);

  const fromPointer = useCallback(
    (event: PointerEvent<SVGSVGElement>) => {
      const box = event.currentTarget.getBoundingClientRect();
      const x = ((event.clientX - box.left) / box.width) * SIZE - C;
      const y = ((event.clientY - box.top) / box.height) * SIZE - C;
      let angle = (Math.atan2(x, -y) * 180) / Math.PI;
      if (angle > 150) angle = -SWEEP / 2;
      if (angle < -150) angle = SWEEP / 2;
      const bounded = Math.max(-SWEEP / 2, Math.min(SWEEP / 2, angle));
      return count <= 1 ? 0 : Math.round(((bounded + SWEEP / 2) / SWEEP) * last);
    },
    [count, last],
  );

  // React attaches wheel listeners as passive, so preventDefault needs a native listener.
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const { position: at, last: max, onChange: change, onInteract: interact } = latest.current;
      interact();
      const delta = event.deltaY > 0 || event.deltaX > 0 ? 1 : -1;
      change(Math.max(0, Math.min(max, at + delta)));
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, []);

  function onKeyDown(event: KeyboardEvent<SVGSVGElement>) {
    const delta = KEY_DELTA[event.key];
    let next: number | null = null;
    if (delta !== undefined) next = clamp(position + delta);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = last;
    if (next === null) return;
    event.preventDefault();
    onInteract();
    onChange(next);
  }

  const angle = angleFor(position, count);
  const [dotX, dotY] = polar(angle, 60);
  const stride = labelStride(count);
  const current = steps[position];
  const ticks: React.ReactNode[] = [];
  const minorStep = 9;
  for (let a = -SWEEP / 2; a <= SWEEP / 2; a += minorStep) {
    const [x1, y1] = polar(a, 53);
    const [x2, y2] = polar(a, 58);
    ticks.push(<line key={`m${a}`} x1={x1} y1={y1} x2={x2} y2={y2} stroke="#1A1B18" strokeWidth={0.7} strokeOpacity={0.5} />);
  }

  return (
    <svg
      ref={ref}
      className="tt-dial block size-[150px] sm:size-[168px]"
      viewBox={`0 0 ${SIZE} ${SIZE}`}
      role="slider"
      tabIndex={count > 0 ? 0 : -1}
      aria-labelledby={labelId}
      aria-valuemin={0}
      aria-valuemax={last}
      aria-valuenow={position}
      aria-valuetext={current ? `Step ${current.stepIndex}, ${current.name}` : "No steps"}
      aria-disabled={count === 0 || undefined}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        if (count === 0) return;
        onInteract();
        dragging.current = true;
        event.currentTarget.setPointerCapture(event.pointerId);
        event.currentTarget.focus();
        onChange(fromPointer(event));
      }}
      onPointerMove={(event) => {
        if (dragging.current) {
          const next = fromPointer(event);
          if (next !== position) onChange(next);
        }
      }}
      onPointerUp={() => {
        dragging.current = false;
      }}
      onPointerCancel={() => {
        dragging.current = false;
      }}
    >
      <defs>
        <radialGradient id="tt-knob-face" cx="40%" cy="34%" r="78%">
          <stop offset="0" stopColor="#FFFFFF" />
          <stop offset="0.7" stopColor="#EDEBE5" />
          <stop offset="1" stopColor="#D9D6CD" />
        </radialGradient>
        <filter id="tt-knob-shadow" x="-30%" y="-30%" width="160%" height="170%">
          <feDropShadow dx="0" dy="3" stdDeviation="3" floodColor="#1A1B18" floodOpacity="0.28" />
        </filter>
      </defs>
      <circle cx={C} cy={C} r={80} fill="#D3CFC4" />
      <circle cx={C} cy={C} r={79} fill="none" stroke="#F2F0EA" strokeWidth={1} />
      <g aria-hidden>
        {ticks}
        {steps.map((step, index) => {
          const a = angleFor(index, count);
          const [x1, y1] = polar(a, 49);
          const [x2, y2] = polar(a, 58);
          const showLabel = index % stride === 0 || index === last;
          const [tx, ty] = polar(a, 71);
          return (
            <g key={step.stepIndex}>
              <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="#1A1B18" strokeWidth={1.6} strokeOpacity={0.9} />
              {showLabel ? (
                <text
                  x={tx}
                  y={ty + 3.8}
                  textAnchor="middle"
                  fill="#1A1B18"
                  className="font-mono"
                  fontSize={10.5}
                  fontWeight={index === position ? 600 : 400}
                >
                  {step.stepIndex}
                </text>
              ) : null}
            </g>
          );
        })}
        {count > 0 ? <circle cx={dotX} cy={dotY} r={2.6} fill="#C84317" /> : null}
      </g>
      <g className="tt-knob" style={{ transform: `rotate(${angle}deg)` }} aria-hidden>
        <circle cx={C} cy={C} r={44} fill="url(#tt-knob-face)" filter="url(#tt-knob-shadow)" stroke="#B8B4A8" strokeWidth={1} />
        <circle cx={C} cy={C} r={36} fill="none" stroke="#D3CFC4" strokeWidth={1} />
        <line x1={C} y1={50} x2={C} y2={66} stroke="#C84317" strokeWidth={3.2} strokeLinecap="round" />
      </g>
    </svg>
  );
}
