"use client";

import type { TraceForkLineage, TrajectoryDiff } from "eve-time-travel/contracts";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { formatDuration, formatSigned } from "../_lib/format";
import { axisScale, formatTick, stepNote, stepStart, type AlignedStep, type Timeline } from "../_lib/timeline";

/** One fork as the timeline draws it. */
export interface ForkLane {
  readonly id: string;
  readonly title: string;
  readonly lineage: TraceForkLineage;
  /** "@3 · output + steering" */
  readonly kind: string;
  readonly timeline: Timeline | null;
  readonly diff: TrajectoryDiff | null;
  readonly aligned: readonly AlignedStep[] | null;
  /** 0 to 1, from the diff; sets ribbon width and colour. */
  readonly score: number;
  /** Set while the fork is being created or its diff is loading. */
  readonly pending: string | null;
  readonly error: string | null;
}

// Ribbon colours: pale blue through violet and magenta to orange, by divergence.
const RAMP: ReadonlyArray<readonly [number, readonly [number, number, number]]> = (
  [
    [0, "#bcd0ff"],
    [0.28, "#a9a6fb"],
    [0.5, "#c35cf0"],
    [0.7, "#f44bcc"],
    [0.86, "#ff6fa6"],
    [1, "#ff8a1e"],
  ] as const
).map(([u, hex]) => [u, [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number]] as const);

export function ribbonColor(u: number): readonly [number, number, number] {
  const t = Math.max(0, Math.min(1, u));
  for (let i = 1; i < RAMP.length; i++) {
    const [u1, c1] = RAMP[i]!;
    if (t <= u1) {
      const [u0, c0] = RAMP[i - 1]!;
      const k = (t - u0) / (u1 - u0 || 1);
      return [c0[0] + (c1[0] - c0[0]) * k, c0[1] + (c1[1] - c0[1]) * k, c0[2] + (c1[2] - c0[2]) * k];
    }
  }
  return RAMP[RAMP.length - 1]![1];
}

const smooth = (t: number) => t * t * (3 - 2 * t);

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(query.matches);
    const onChange = () => setReduced(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return reduced;
}

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 720px)");
    setNarrow(query.matches);
    const onChange = () => setNarrow(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);
  return narrow;
}

export function ForkTimeline({
  base,
  lanes,
  step,
  forkId,
  reveal,
  playing,
  instantMove,
  onStep,
  onSelectFork,
  onTogglePlay,
  emptyLanes,
}: {
  readonly base: Timeline;
  readonly lanes: readonly ForkLane[];
  readonly step: number;
  readonly forkId: string | null;
  /** A fork that just finished: its ribbon peels in once. */
  readonly reveal: string | null;
  readonly playing: boolean;
  /** The last step change came from the keyboard: move the playhead without a spring. */
  readonly instantMove: boolean;
  readonly onStep: (stepIndex: number, source: "pointer" | "keyboard") => void;
  readonly onSelectFork: (id: string) => void;
  readonly onTogglePlay: () => void;
  readonly emptyLanes: React.ReactNode;
}) {
  const reducedMotion = usePrefersReducedMotion();
  const narrow = useNarrow();
  const tlRef = useRef<HTMLDivElement>(null);
  const axisRef = useRef<HTMLDivElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const lanesRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const playheadRef = useRef<HTMLDivElement>(null);
  const capRef = useRef<HTMLSpanElement>(null);
  const dotRef = useRef<HTMLSpanElement>(null);
  const [hoverLane, setHoverLane] = useState<string | null>(null);
  const [size, setSize] = useState(0);
  const revealProgress = useRef(new Map<string, number>());

  const steps = base.steps;
  const position = Math.max(
    0,
    steps.findIndex((item) => item.stepIndex === step),
  );
  const current = steps[position];

  const scale = useMemo(() => {
    const longest = Math.max(base.durationMs, ...lanes.map((lane) => lane.timeline?.durationMs ?? 0));
    return axisScale(longest, narrow ? 4 : 9);
  }, [base.durationMs, lanes, narrow]);
  const frac = useCallback((ms: number) => Math.max(0, Math.min(1, ms / scale.max)), [scale.max]);
  const pct = (ms: number) => `${frac(ms) * 100}%`;
  const ticks = useMemo(() => {
    const out: number[] = [];
    for (let ms = 0; ms <= scale.max + 1; ms += scale.tick) out.push(ms);
    return out;
  }, [scale]);

  // ---- geometry shared by the canvas and the playhead ----
  const geometry = useCallback(() => {
    const tl = tlRef.current;
    const axis = axisRef.current;
    if (!tl || !axis) return null;
    const a = axis.getBoundingClientRect();
    const t = tl.getBoundingClientRect();
    return { left: a.left - t.left, width: a.width, axisLeft: a.left - t.left, axisRight: a.right - t.left };
  }, []);

  // ---- ribbons ----
  const draw = useCallback(() => {
    const tl = tlRef.current;
    const canvas = canvasRef.current;
    const rows = rowsRef.current;
    const lanesEl = lanesRef.current;
    const g = geometry();
    if (!tl || !canvas || !rows || !lanesEl || !g) return;
    const dpr = window.devicePixelRatio || 1;
    const w = tl.clientWidth;
    const h = tl.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const xAt = (ms: number) => g.left + frac(ms) * g.width;

    const centerline = (lane: ForkLane, index: number) => {
      const branch = lane.lineage.branchStepIndex;
      const rowIndex = steps.findIndex((item) => item.stepIndex === branch);
      const row = rows.children[rowIndex] as HTMLElement | undefined;
      const laneEl = lanesEl.children[index] as HTMLElement | undefined;
      if (!row || !laneEl || !lane.timeline) return null;
      const yRow = row.offsetTop + rows.offsetTop + row.offsetHeight * 0.5 + 5;
      const yLane = laneEl.offsetTop + lanesEl.offsetTop + laneEl.offsetHeight / 2;
      const forkStep = lane.timeline.steps.find((item) => item.stepIndex === branch) ?? steps[rowIndex];
      const x0 = xAt(forkStep ? stepStart(forkStep) : 0);
      const xe = Math.max(x0 + 6, xAt(lane.timeline.durationMs));
      const dy = yLane - yRow;
      const dx = Math.min(Math.max(28, dy * 0.42), Math.max(28, xe - x0));
      const pts: Array<[number, number]> = [];
      const n1 = 40;
      for (let k = 0; k <= n1; k++) {
        const t = k / n1;
        const it = 1 - t;
        const x = it ** 3 * x0 + 3 * it * it * t * (x0 + dx * 0.12) + 3 * it * t * t * (x0 + dx * 0.4) + t ** 3 * (x0 + dx);
        const y = it ** 3 * yRow + 3 * it * it * t * (yRow + dy * 0.6) + 3 * it * t * t * yLane + t ** 3 * yLane;
        pts.push([x, y]);
      }
      const run = xe - (x0 + dx);
      const n2 = Math.max(2, Math.round(Math.max(0, run) / 4));
      for (let k = 1; k <= n2; k++) pts.push([x0 + dx + (Math.max(0, run) * k) / n2, yLane]);
      return { pts, x0, xe, yLane, run, xc: x0 + dx };
    };

    const drawRibbon = (lane: ForkLane, index: number, active: boolean, hovered: boolean) => {
      const c = centerline(lane, index);
      if (!c) return;
      const progress = revealProgress.current.get(lane.id) ?? 1;
      const { pts, run } = c;
      const W = 2.5 + lane.score * 13.5;
      const total = pts.length;
      const upto = Math.max(2, Math.round(total * progress));
      const nrm: Array<[number, number]> = [];
      const arc: number[] = [0];
      for (let k = 0; k < total; k++) {
        const a = pts[Math.max(0, k - 1)]!;
        const b = pts[Math.min(total - 1, k + 1)]!;
        const ddx = b[0] - a[0];
        const ddy = b[1] - a[1];
        const l = Math.hypot(ddx, ddy) || 1;
        nrm.push([-ddy / l, ddx / l]);
        if (k) arc.push(arc[k - 1]! + Math.hypot(pts[k]![0] - pts[k - 1]![0], pts[k]![1] - pts[k - 1]![1]));
      }
      const L = arc[total - 1] || 1;
      const curveEnd = arc[40] || L;
      const twistAt = run > 90 ? curveEnd + (L - curveEnd) * 0.55 : -1;
      const strands = Math.max(7, Math.round(W * 3.2));
      let seed = 17 + index * 31;
      const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      const baseAlpha = active ? 0.95 : hovered ? 0.8 : 0.5;
      for (let j = 0; j < strands; j++) {
        const u = j / (strands - 1) - 0.5;
        const jit = (rnd() - 0.5) * 26;
        const lw = 0.7 + rnd() * 1.1;
        const aj = 0.55 + rnd() * 0.45;
        const edge = Math.min(1, (0.5 - Math.abs(u)) / 0.12 + 0.25);
        const P: Array<[number, number]> = [];
        const C: number[] = [];
        for (let k = 0; k < upto; k++) {
          const a = arc[k]!;
          const grow = smooth(Math.min(1, a / Math.max(18, curveEnd * 0.9)));
          let width = 0.8 + (W - 0.8) * grow;
          let flip = 1;
          if (twistAt > 0) {
            const tw = (a - twistAt) / 46;
            if (Math.abs(tw) < 1) width *= Math.max(0.14, Math.abs(Math.sin(((tw + 1) * Math.PI) / 2 + Math.PI / 2)));
            if (tw > 0) flip = -1;
          }
          const along = Math.min(1, a / Math.max(60, L * 0.6));
          C.push(lane.score * smooth(along) + u * flip * 0.16 + (flip < 0 ? 0.08 : 0));
          P.push([pts[k]![0] + nrm[k]![0] * u * width, pts[k]![1] + nrm[k]![1] * u * width]);
        }
        ctx.lineWidth = lw;
        ctx.lineCap = "butt";
        ctx.lineJoin = "round";
        const STEP = 6;
        for (let k0 = 0; k0 < P.length - 1; k0 += STEP) {
          const k1 = Math.min(P.length - 1, k0 + STEP);
          const [r, gg, bb] = ribbonColor(C[(k0 + k1) >> 1]!);
          ctx.strokeStyle = `rgba(${(r + jit) | 0},${(gg + jit) | 0},${(bb + jit) | 0},${(baseAlpha * aj * edge).toFixed(3)})`;
          ctx.beginPath();
          ctx.moveTo(P[k0]![0], P[k0]![1]);
          for (let k = k0 + 1; k <= k1; k++) ctx.lineTo(P[k]![0], P[k]![1]);
          ctx.stroke();
        }
      }
      // Step notches: where each forked step after the branch starts, a white hairline across the band.
      if (progress >= 1 && lane.timeline) {
        ctx.strokeStyle = "rgba(255,255,255,.9)";
        ctx.lineWidth = 1;
        for (const item of lane.timeline.steps) {
          if (item.stepIndex <= lane.lineage.branchStepIndex) continue;
          const x = xAt(stepStart(item));
          if (x < c.x0 + 30 || x > c.xe - 2) continue;
          ctx.beginPath();
          ctx.moveTo(x, c.yLane - W / 2 - 1);
          ctx.lineTo(x, c.yLane + W / 2 + 1);
          ctx.stroke();
        }
      }
    };

    lanes.forEach((lane, index) => {
      if (lane.id !== forkId && lane.diff) drawRibbon(lane, index, false, lane.id === hoverLane);
    });
    const activeIndex = lanes.findIndex((lane) => lane.id === forkId);
    const active = lanes[activeIndex];
    if (active?.diff) drawRibbon(active, activeIndex, true, false);

    // The fork's counterpart of the playhead step, as a ring on its ribbon.
    const dot = dotRef.current;
    if (dot) {
      const row = active?.aligned?.find((item) => item.base?.stepIndex === step) ?? null;
      const c = active?.diff ? centerline(active, activeIndex) : null;
      const fx = row?.fork ? xAt(stepStart(row.fork)) : -1;
      const ready = (revealProgress.current.get(active?.id ?? "") ?? 1) >= 1;
      if (!active || !row?.fork || !c || !ready || row.fork.stepIndex < active.lineage.branchStepIndex || fx < c.xc - 1 || fx > c.xe + 1) {
        dot.hidden = true;
      } else {
        dot.hidden = false;
        dot.style.left = `${fx}px`;
        dot.style.top = `${c.yLane}px`;
      }
    }
  }, [geometry, frac, lanes, forkId, hoverLane, steps, step]);

  // ---- playhead: a restrained spring for pointer moves, instant for keys ----
  const spring = useRef({ x: 0, v: 0, target: 0, raf: 0, last: 0, placed: false });
  const placePlayhead = useCallback(
    (instant: boolean) => {
      const g = geometry();
      const ph = playheadRef.current;
      const cap = capRef.current;
      const axis = axisRef.current;
      if (!g || !ph || !current || !cap || !axis) return;
      const x = g.left + frac(stepStart(current)) * g.width;
      const s = spring.current;
      s.target = x;

      // The time label stays inside the axis and hides any tick it would cover.
      const capW = cap.offsetWidth;
      const capLeft = Math.max(g.axisLeft, Math.min(g.axisRight - capW, x - capW / 2));
      cap.style.transform = `translateX(${capLeft - x}px)`;
      const tlLeft = tlRef.current?.getBoundingClientRect().left ?? 0;
      for (const tick of Array.from(axis.querySelectorAll<HTMLElement>(".tt-tick"))) {
        const box = tick.getBoundingClientRect();
        const left = box.left - tlLeft;
        const right = box.right - tlLeft;
        const overlap = right > capLeft - 6 && left < capLeft + capW + 6;
        if (overlap) tick.setAttribute("data-hidden", "");
        else tick.removeAttribute("data-hidden");
      }

      if (instant || reducedMotion || !s.placed) {
        cancelAnimationFrame(s.raf);
        s.raf = 0;
        s.x = x;
        s.v = 0;
        s.placed = true;
        ph.style.transform = `translateX(${x}px)`;
        return;
      }
      if (s.raf) return;
      s.last = performance.now();
      const tick = (now: number) => {
        const dt = Math.min(0.032, (now - s.last) / 1000);
        s.last = now;
        const accel = -320 * (s.x - s.target) - 34 * s.v; // damping ratio ~0.95: arrives without wobble
        s.v += accel * dt;
        s.x += s.v * dt;
        ph.style.transform = `translateX(${s.x}px)`;
        if (Math.abs(s.x - s.target) < 0.2 && Math.abs(s.v) < 2) {
          s.x = s.target;
          s.v = 0;
          ph.style.transform = `translateX(${s.x}px)`;
          s.raf = 0;
          return;
        }
        s.raf = requestAnimationFrame(tick);
      };
      s.raf = requestAnimationFrame(tick);
    },
    [geometry, frac, current, reducedMotion],
  );

  useEffect(() => () => cancelAnimationFrame(spring.current.raf), []);

  // Size changes re-measure everything without animating.
  useLayoutEffect(() => {
    const tl = tlRef.current;
    if (!tl) return;
    const observer = new ResizeObserver(() => setSize((n) => n + 1));
    observer.observe(tl);
    void document.fonts?.ready.then(() => setSize((n) => n + 1));
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    placePlayhead(true);
    draw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [size, lanes, scale]);

  useLayoutEffect(() => {
    placePlayhead(instantMove);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  useEffect(() => {
    draw();
  }, [draw]);

  // A new fork's ribbon peels in once (an occasional moment, so it may take 700ms).
  useEffect(() => {
    if (!reveal) return;
    const lane = lanes.find((item) => item.id === reveal);
    if (!lane?.diff || revealProgress.current.has(`done:${reveal}`)) return;
    revealProgress.current.set(`done:${reveal}`, 1);
    if (reducedMotion) {
      revealProgress.current.set(reveal, 1);
      draw();
      return;
    }
    const t0 = performance.now();
    let raf = 0;
    const grow = (now: number) => {
      const p = Math.min(1, (now - t0) / 700);
      revealProgress.current.set(reveal, 1 - Math.pow(1 - p, 3));
      draw();
      if (p < 1) raf = requestAnimationFrame(grow);
    };
    revealProgress.current.set(reveal, 0);
    raf = requestAnimationFrame(grow);
    return () => {
      cancelAnimationFrame(raf);
      revealProgress.current.set(reveal, 1);
    };
  }, [reveal, lanes, reducedMotion, draw]);

  // ---- scrubbing: dragging the axis snaps to the step under the pointer ----
  const dragging = useRef(false);
  const stepAtX = (clientX: number) => {
    const axis = axisRef.current;
    if (!axis) return step;
    const r = axis.getBoundingClientRect();
    const ms = ((clientX - r.left) / Math.max(1, r.width)) * scale.max;
    let best = steps[0]?.stepIndex ?? 0;
    for (const item of steps) if (stepStart(item) <= ms + 1) best = item.stepIndex;
    return best;
  };

  const endStyle = (ms: number, extra = 12): CSSProperties => ({
    left: `calc(var(--label-w) + (100% - var(--label-w) - var(--end-w)) * ${frac(ms)} + ${extra}px)`,
  });

  return (
    <section className="tt-timeline" aria-label="Run timeline">
      <div className="tt-tl" ref={tlRef}>
        <div className="tt-axis-row">
          <div className="tt-stepper">
            <button
              type="button"
              className="tt-icon-btn"
              aria-label="Previous step"
              disabled={position <= 0}
              onClick={() => steps[position - 1] && onStep(steps[position - 1]!.stepIndex, "pointer")}
            >
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
                <path d="M7.5 2 3.5 6l4 4" stroke="currentColor" strokeWidth="1.5" fill="none" />
              </svg>
            </button>
            <button
              type="button"
              className="tt-icon-btn"
              aria-label="Next step"
              disabled={position >= steps.length - 1}
              onClick={() => steps[position + 1] && onStep(steps[position + 1]!.stepIndex, "pointer")}
            >
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
                <path d="M4.5 2l4 4-4 4" stroke="currentColor" strokeWidth="1.5" fill="none" />
              </svg>
            </button>
            <button
              type="button"
              className="tt-icon-btn"
              aria-label={playing ? "Pause replay" : "Replay the run step by step"}
              aria-pressed={playing}
              disabled={steps.length < 2}
              onClick={onTogglePlay}
            >
              {playing ? (
                <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
                  <path d="M3.5 2.5v7M8.5 2.5v7" stroke="currentColor" strokeWidth="1.5" />
                </svg>
              ) : (
                <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
                  <path d="M3.5 2.2v7.6L9.6 6z" fill="currentColor" />
                </svg>
              )}
            </button>
            <kbd className="tt-kbd">←</kbd>
            <kbd className="tt-kbd">→</kbd>
            <span className="now" aria-live="polite">
              {current ? (
                <>
                  <b>Step {current.stepIndex}</b> · {formatDuration(stepStart(current))}
                </>
              ) : (
                "No steps yet"
              )}
            </span>
          </div>
          <div
            ref={axisRef}
            className="tt-axis"
            role="slider"
            tabIndex={0}
            aria-label="Playhead"
            aria-valuemin={steps[0]?.stepIndex ?? 0}
            aria-valuemax={steps[steps.length - 1]?.stepIndex ?? 0}
            aria-valuenow={step}
            aria-valuetext={current ? `Step ${current.stepIndex}, ${current.name}` : "No steps"}
            onPointerDown={(event) => {
              dragging.current = true;
              event.currentTarget.setPointerCapture(event.pointerId);
              onStep(stepAtX(event.clientX), "pointer");
            }}
            onPointerMove={(event) => {
              if (!dragging.current) return;
              const next = stepAtX(event.clientX);
              if (next !== step) onStep(next, "pointer");
            }}
            onPointerUp={() => {
              dragging.current = false;
            }}
            onPointerCancel={() => {
              dragging.current = false;
            }}
            onKeyDown={(event) => {
              if (event.key === "Home" && steps[0]) {
                event.preventDefault();
                onStep(steps[0].stepIndex, "keyboard");
              } else if (event.key === "End" && steps.length > 0) {
                event.preventDefault();
                onStep(steps[steps.length - 1]!.stepIndex, "keyboard");
              }
            }}
          >
            {ticks.map((ms, index) => (
              <span
                key={ms}
                className={`tt-tick${index === 0 ? " first" : index === ticks.length - 1 ? " last" : ""}`}
                style={{ left: pct(ms) }}
              >
                {formatTick(ms, scale.tick)}
              </span>
            ))}
          </div>
        </div>
        <div className="tt-grid" aria-hidden>
          {ticks.map((ms) => (
            <i key={ms} style={{ left: pct(ms) }} />
          ))}
        </div>

        <div className="tt-group-label">
          <span>Original</span>
        </div>
        <div className="tt-rows" ref={rowsRef} role="listbox" aria-label="Steps of the original run">
          {steps.map((item) => {
            const note = stepNote(item);
            const barAt = item.toolAt ?? item.modelAt;
            const barMs = item.toolMs ?? item.modelMs;
            const selected = item.stepIndex === step;
            return (
              <button
                key={item.stepIndex}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={selected}
                aria-current={selected ? "step" : undefined}
                aria-label={`Step ${item.stepIndex}, ${item.name}, ${item.status}, ${formatDuration(barMs)}`}
                className="tt-step"
                onClick={() => onStep(item.stepIndex, "pointer")}
              >
                <span className="name">
                  <span className="idx">{item.stepIndex}</span>
                  <span className="tool">{item.name}</span>
                </span>
                <span className="tt-plot">
                  {item.modelMs > 0 ? (
                    <span className="model" style={{ left: pct(item.modelAt), width: pct(item.modelMs) }} />
                  ) : null}
                  <span
                    className={`bar${item.status === "failed" ? " failed" : item.status === "paused" || item.status === "running" ? " waiting" : ""}`}
                    style={{ left: pct(barAt), width: pct(barMs) }}
                  />
                  <span className={`note ${note.tone}`} style={{ left: `calc(${pct(barAt + barMs)} + 8px)` }}>
                    {note.text}
                  </span>
                </span>
              </button>
            );
          })}
        </div>

        <div className="tt-group-label">
          <span>Forks</span>
        </div>
        {lanes.length === 0 ? (
          <div className="tt-lanes-empty">{emptyLanes}</div>
        ) : null}
        <div className="tt-lanes" ref={lanesRef} role="radiogroup" aria-label="Forks" hidden={lanes.length === 0}>
          {lanes.map((lane) => {
            const checked = lane.id === forkId;
            const branch = (lane.timeline ?? base).steps.find((item) => item.stepIndex === lane.lineage.branchStepIndex);
            const x0 = branch ? stepStart(branch) : 0;
            const status = lane.timeline?.trace.status;
            return (
              <button
                key={lane.id}
                type="button"
                role="radio"
                aria-checked={checked}
                tabIndex={checked ? 0 : -1}
                aria-label={`${lane.title}, branches at step ${lane.lineage.branchStepIndex}${lane.pending ? `, ${lane.pending}` : status ? `, ${status}` : ""}`}
                className="tt-lane"
                onClick={() => onSelectFork(lane.id)}
                onPointerEnter={() => setHoverLane(lane.id)}
                onPointerLeave={() => setHoverLane(null)}
              >
                <span className="lbl">
                  <span className="t">{lane.title}</span>
                  <span className="k">{lane.kind}</span>
                </span>
                {lane.diff && lane.timeline && !lane.pending ? (
                  <span className="end" style={endStyle(lane.timeline.durationMs)}>
                    <span className={status === "completed" ? "tt-ok" : status === "failed" ? "tt-fail" : undefined}>{status}</span>
                    {" · "}
                    {formatSigned(lane.diff.tokenDelta)} tok
                  </span>
                ) : (
                  <>
                    <span
                      className="pending"
                      style={{
                        left: `calc(var(--label-w) + (100% - var(--label-w) - var(--end-w)) * ${frac(x0)})`,
                        right: "var(--end-w)",
                      }}
                    />
                    <span className="pending-t" style={endStyle(x0, 24)}>
                      {lane.error ?? lane.pending ?? "Diffing trajectories…"}
                    </span>
                  </>
                )}
              </button>
            );
          })}
        </div>
        <canvas className="art" ref={canvasRef} aria-hidden />
        <span className="tt-fork-dot" ref={dotRef} hidden />
        <div className="tt-playhead" ref={playheadRef} aria-hidden>
          <span className="cap" ref={capRef}>
            {current ? `${(stepStart(current) / 1000).toFixed(2)}s` : "0s"}
          </span>
        </div>
      </div>
    </section>
  );
}
