"use client";

import { useQueryClient } from "@tanstack/react-query";
import type { ForkRequest, TraceRecord } from "eve-time-travel/contracts";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { errorMessage, exportEval } from "../_lib/api";
import { formatDuration, formatTokens, shortId, totalTokens } from "../_lib/format";
import { traceKeys, useExportEvalQuery, useForkDiffQueries, useForkTraceMutation, useTraceDetailQuery } from "../_lib/queries";
import { focusStep } from "../_lib/steps";
import {
  alignSteps,
  buildTimeline,
  divergenceScore,
  forkChanges,
  forkTitle,
  lastFailedStep,
  modelName,
  type Timeline,
} from "../_lib/timeline";
import { COMPARE_TABS, ForkCompare, downloadEval, type CompareTab } from "./fork-compare";
import type { ModelRouteKind } from "../../agent/lib/model-route";
import { ForkPopover } from "./fork-popover";
import { ForkTimeline, type ForkLane } from "./fork-timeline";

const EMPTY: readonly TraceRecord[] = [];
const PENDING_ID = "pending-fork";

function byCreated(a: TraceRecord, b: TraceRecord): number {
  return Date.parse(a.createdAt) - Date.parse(b.createdAt);
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName);
}

function laneKind(branchStepIndex: number, changes: readonly string[]): string {
  return `@${branchStepIndex} · ${changes.length > 0 ? changes.join(" + ") : "replay"}`;
}

/** The headline: what happened to the run, then its cost and what its forks did, in one sentence. */
function runHeadline(base: Timeline, lanes: readonly ForkLane[]): { readonly lead: string; readonly rest: string } {
  const trace = base.trace;
  const failedAt = lastFailedStep(base) ?? base.steps[base.steps.length - 1]?.stepIndex;
  const waitingAt = base.steps.find((step) => step.status === "paused")?.stepIndex;
  const lead =
    trace.status === "failed"
      ? failedAt === undefined
        ? "This run failed."
        : `This run failed at step ${failedAt}.`
      : trace.status === "completed"
        ? "This run completed."
        : trace.status === "paused"
          ? waitingAt === undefined
            ? "This run is waiting for approval."
            : `This run is waiting for approval at step ${waitingAt}.`
          : trace.status === "running"
            ? "This run is still running."
            : "This run was cancelled.";
  const cost = `${formatDuration(base.durationMs)} and ${formatTokens(totalTokens(trace))} tokens on ${modelName(trace.model)}`;
  const settled = lanes.filter((lane) => lane.diff && !lane.pending);
  let forks: string;
  if (lanes.length === 0) forks = "no forks yet.";
  else if (trace.status === "failed") {
    const fixed = settled.filter((lane) => lane.diff!.forkStatus === "completed").length;
    forks = `${fixed} of its ${lanes.length} fork${lanes.length === 1 ? "" : "s"} finish${fixed === 1 && lanes.length === 1 ? "es" : ""} the job.`;
  } else {
    const changed = settled.filter((lane) => lane.diff!.outcomeChanged).length;
    forks = `${changed} of its ${lanes.length} fork${lanes.length === 1 ? "" : "s"} change the outcome.`;
  }
  return { lead, rest: `${cost}; ${forks}` };
}

export function RunStudio({
  selectedId,
  initialForkId,
  frame,
  onForkChange,
  onAskDebugger,
  askLabel,
  overlayOpen,
  modelRoute,
}: {
  readonly selectedId: string;
  readonly initialForkId: string | undefined;
  /** Renders the page frame (header + body) around the studio's own header actions. */
  readonly frame: (parts: { readonly title: string | null; readonly actions: ReactNode; readonly body: ReactNode }) => ReactNode;
  readonly onForkChange: (forkId: string | undefined) => void;
  readonly onAskDebugger: (trace: TraceRecord) => void;
  readonly askLabel: string;
  /** The session sheet is open: page shortcuts pause. */
  readonly overlayOpen: boolean;
  readonly modelRoute: ModelRouteKind;
}) {
  const queryClient = useQueryClient();
  const detailQuery = useTraceDetailQuery(selectedId);
  const detail = detailQuery.data && detailQuery.data.trace.sessionId === selectedId ? detailQuery.data : null;
  const selected = detail?.trace ?? null;
  const parentId = selected?.fork?.parentSessionId ?? null;
  const parentQuery = useTraceDetailQuery(parentId);
  const parentDetail = parentQuery.data && parentQuery.data.trace.sessionId === parentId ? parentQuery.data : null;

  const baseTrace: TraceRecord | null = selected ? (selected.fork ? (parentDetail?.trace ?? null) : selected) : null;
  const forkTraces = useMemo(
    () => [...(selected?.fork ? (parentDetail?.forks ?? EMPTY) : (detail?.forks ?? EMPTY))].sort(byCreated),
    [selected, parentDetail, detail],
  );
  // A live fork runs in its own session and only its capture hook updates its trace: keep
  // re-reading while one is still running or waiting for an approval.
  const liveForkOpen = forkTraces.some((trace) => trace.status === "running" || trace.status === "paused");
  useEffect(() => {
    if (!liveForkOpen) return;
    const timer = window.setInterval(() => void queryClient.invalidateQueries({ queryKey: traceKeys.all }), 2500);
    return () => window.clearInterval(timer);
  }, [liveForkOpen, queryClient]);
  const base = useMemo(() => (baseTrace ? buildTimeline(baseTrace) : null), [baseTrace]);
  const forkTimelines = useMemo(() => forkTraces.map(buildTimeline), [forkTraces]);
  const baseId = baseTrace?.sessionId ?? null;
  const diffQueries = useForkDiffQueries(baseId, forkTraces.map((trace) => trace.sessionId));
  const diffSignature = diffQueries.map((query) => `${query.dataUpdatedAt}:${query.errorUpdatedAt}:${query.status}`).join("|");

  // ---- creating a fork ----
  const forkMutation = useForkTraceMutation();
  const [reveal, setReveal] = useState<string | null>(null);
  const creating = forkMutation.isPending ? forkMutation.variables : undefined;

  const lanes: readonly ForkLane[] = useMemo(() => {
    if (!base) return [];
    const out: ForkLane[] = forkTimelines.map((timeline, index) => {
      const trace = timeline.trace;
      const lineage = trace.fork!;
      const query = diffQueries[index];
      const diff = query?.data && query.data.forkSessionId === trace.sessionId ? query.data : null;
      return {
        id: trace.sessionId,
        title: forkTitle(trace),
        lineage,
        kind: laneKind(lineage.branchStepIndex, forkChanges(lineage)),
        timeline,
        diff,
        aligned: diff ? alignSteps(diff, base, timeline) : null,
        score: diff ? divergenceScore(diff, base.trace) : 0,
        pending: trace.status === "running" && !diff ? "Running live…" : null,
        error: query?.error ? `Diff failed: ${errorMessage(query.error)}` : null,
      };
    });
    if (creating && baseId && creating.sessionId === baseId) {
      const body = creating.body;
      const lineage = {
        parentSessionId: baseId,
        branchStepIndex: body.branchStepIndex,
        createdAt: new Date().toISOString(),
        ...(body.overrideToolName ? { overrideToolName: body.overrideToolName, overrideToolOutput: body.overrideToolOutput } : {}),
        ...(body.injectedSteering ? { injectedSteering: body.injectedSteering } : {}),
        ...(body.modelOverride ? { modelOverride: body.modelOverride } : {}),
      };
      const title = (body.title ?? "Fork").replace(/^Fork: /, "");
      out.push({
        id: PENDING_ID,
        title: title.charAt(0).toUpperCase() + title.slice(1),
        lineage,
        kind: laneKind(body.branchStepIndex, forkChanges(lineage)),
        timeline: null,
        diff: null,
        aligned: null,
        score: 0,
        pending: body.executeLive ? "Starting a live fork…" : "Simulating counterfactual…",
        error: null,
      });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, forkTimelines, diffSignature, creating, baseId]);

  // ---- selection ----
  const [pickedFork, setPickedFork] = useState<string | null>(initialForkId ?? null);
  const forkId: string | null = creating
    ? PENDING_ID
    : lanes.some((lane) => lane.id === pickedFork)
      ? pickedFork
      : selected?.fork
        ? selected.sessionId
        : (lanes[0]?.id ?? null);
  const lane = lanes.find((item) => item.id === forkId) ?? null;

  const [stepState, setStepState] = useState<{ readonly key: string | null; readonly step: number | null; readonly source: "pointer" | "keyboard" }>({
    key: null,
    step: null,
    source: "pointer",
  });
  const defaultStep = useMemo(() => {
    if (!base) return 0;
    const fromFork = lanes.find((item) => item.id === forkId)?.lineage.branchStepIndex;
    if (fromFork !== undefined && base.steps.some((step) => step.stepIndex === fromFork)) return fromFork;
    return focusStep(base.steps.map((step) => step.entry))?.stepIndex ?? 0;
    // Only the run's first look picks a default; later fork changes keep the playhead.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base?.trace.sessionId, lanes.length > 0]);
  const step =
    stepState.key === baseId && base?.steps.some((item) => item.stepIndex === stepState.step) ? stepState.step! : defaultStep;
  const currentStep = base?.steps.find((item) => item.stepIndex === step);

  const setStep = useCallback(
    (stepIndex: number, source: "pointer" | "keyboard" = "pointer") => setStepState({ key: baseId, step: stepIndex, source }),
    [baseId],
  );

  const selectFork = useCallback(
    (id: string) => {
      if (id === PENDING_ID) return;
      setPickedFork(id);
      onForkChange(id);
    },
    [onForkChange],
  );

  // ---- replay ----
  const [playing, setPlaying] = useState(false);
  useEffect(() => setPlaying(false), [baseId]);
  useEffect(() => {
    if (!playing || !base) return;
    const position = base.steps.findIndex((item) => item.stepIndex === step);
    if (position >= base.steps.length - 1) {
      setPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => setStep(base.steps[position + 1]!.stepIndex), 700);
    return () => window.clearTimeout(timer);
  }, [playing, step, base, setStep]);

  // ---- comparison ----
  const [tab, setTab] = useState<CompareTab>("step");
  const [evalSide, setEvalSide] = useState<"base" | "fork">("base");
  const evalId = tab === "eval" ? (evalSide === "fork" && lane?.timeline ? lane.id : baseId) : null;
  const evalQuery = useExportEvalQuery(evalId);
  const evalData = evalQuery.data && evalQuery.data.sessionId === evalId ? evalQuery.data : null;

  // ---- fork popover ----
  const [popOpen, setPopOpen] = useState(false);
  const [forkError, setForkError] = useState<string | null>(null);
  const [announce, setAnnounce] = useState("");

  function runFork(body: ForkRequest) {
    if (!baseId) return;
    setForkError(null);
    setAnnounce(`Forking at step ${body.branchStepIndex}`);
    forkMutation.mutate(
      { sessionId: baseId, body },
      {
        onSuccess: (response) => {
          const id = response.forkedTrace.sessionId;
          setPickedFork(id);
          onForkChange(id);
          setReveal(id);
          setAnnounce(
            response.mode === "live"
              ? `Live fork ${shortId(id)} started`
              : `Fork at step ${body.branchStepIndex} ready: ${response.forkedTrace.status}`,
          );
        },
        onError: (error) => {
          setForkError(errorMessage(error));
          setAnnounce("The fork failed");
          setPopOpen(true);
        },
      },
    );
  }

  const [exportNote, setExportNote] = useState<string | null>(null);
  async function exportBaseEval() {
    if (!baseId) return;
    setTab("eval");
    setEvalSide("base");
    try {
      const result = await queryClient.fetchQuery({
        queryKey: traceKeys.exportEval(baseId),
        queryFn: ({ signal }) => exportEval(baseId, signal),
      });
      if (!downloadEval(result)) setExportNote("Download was blocked; use Copy code in the Eval tab.");
    } catch (error) {
      setExportNote(errorMessage(error));
    }
  }

  // ---- keyboard: steps, forks, tabs and the fork form ----
  const keyState = useRef({ base, step, lanes, forkId, popOpen, overlayOpen });
  keyState.current = { base, step, lanes, forkId, popOpen, overlayOpen };
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const s = keyState.current;
      if (event.metaKey || event.ctrlKey || event.altKey || s.popOpen || s.overlayOpen || !s.base) return;
      if (isTypingTarget(event.target)) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest('[role="dialog"]')) return;
      const inTabs = Boolean(target?.closest('[role="tablist"], [role="radiogroup"][data-slot="segmented-control"]'));
      const inScroller = target?.tagName === "PRE";
      const steps = s.base.steps;
      const position = steps.findIndex((item) => item.stepIndex === s.step);
      const selectable = s.lanes.filter((item) => item.id !== PENDING_ID);
      const forkIndex = selectable.findIndex((item) => item.id === s.forkId);
      const moveFork = (delta: number) => {
        const next = selectable[Math.max(0, Math.min(selectable.length - 1, forkIndex + delta))];
        if (!next) return;
        selectFork(next.id);
        if (target?.classList.contains("tt-lane")) {
          requestAnimationFrame(() =>
            document.querySelector<HTMLElement>(`.tt-lane[aria-checked="true"]`)?.focus(),
          );
        }
      };
      switch (event.key) {
        case "ArrowLeft":
        case "[":
          if (inTabs || inScroller) return;
          event.preventDefault();
          setPlaying(false);
          if (position > 0) setStep(steps[position - 1]!.stepIndex, "keyboard");
          break;
        case "ArrowRight":
        case "]":
          if (inTabs || inScroller) return;
          event.preventDefault();
          setPlaying(false);
          if (position < steps.length - 1) setStep(steps[position + 1]!.stepIndex, "keyboard");
          break;
        case "ArrowDown":
        case "j":
          if (inScroller || selectable.length === 0) return;
          event.preventDefault();
          moveFork(1);
          break;
        case "ArrowUp":
        case "k":
          if (inScroller || selectable.length === 0) return;
          event.preventDefault();
          moveFork(-1);
          break;
        case "1":
        case "2":
        case "3":
        case "4":
          setTab(COMPARE_TABS[Number(event.key) - 1]!);
          break;
        case "f":
        case "F":
          event.preventDefault();
          setPopOpen(true);
          break;
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [selectFork, setStep]);

  // ---- render ----
  const detailError = detailQuery.error ? errorMessage(detailQuery.error) : parentQuery.error ? errorMessage(parentQuery.error) : null;

  if (!base || !baseTrace) {
    return frame({
      title: selected?.title ?? null,
      actions: null,
      body: (
        <section className="tt-run" aria-live="polite">
          {detailError ? (
            <h1 className="tt-error">
              This run did not load: {detailError}
              <button type="button" className="tt-link" onClick={() => void detailQuery.refetch()}>
                Retry
              </button>
            </h1>
          ) : (
            <h1>
              <span className="tt-soft">Loading {selected?.fork ? "the parent run" : "the run"}…</span>
            </h1>
          )}
        </section>
      ),
    });
  }

  const headline = runHeadline(base, lanes);
  const actions = (
    <>
      <button type="button" className="tt-btn outline hide-narrow" onClick={() => void exportBaseEval()}>
        Export eval
      </button>
      <ForkPopover
        trace={baseTrace}
        step={currentStep}
        open={popOpen}
        onOpenChange={(next) => {
          setPopOpen(next);
          if (next) setPlaying(false);
        }}
        onSubmit={runFork}
        error={forkError}
        onAskDebugger={() => onAskDebugger(baseTrace)}
        askLabel={askLabel}
        modelRoute={modelRoute}
      />
    </>
  );

  return frame({
    title: baseTrace.title,
    actions,
    body: (
      <>
        <section className="tt-run" aria-label="Run">
          <h1>
            {headline.lead} <span className="tt-soft">{headline.rest}</span>
          </h1>
          {exportNote ? (
            <p className="tt-error" style={{ marginTop: 6, fontSize: 13 }}>
              {exportNote}
            </p>
          ) : null}
        </section>
        <div>
          {base.steps.length === 0 ? (
            <section className="tt-timeline">
              <p className="tt-mute" style={{ margin: "12px 0 0" }}>
                No steps recorded yet. Steps appear here as the agent calls tools.
              </p>
            </section>
          ) : (
            <ForkTimeline
              base={base}
              lanes={lanes}
              step={step}
              forkId={forkId}
              reveal={reveal}
              playing={playing}
              instantMove={stepState.source === "keyboard"}
              onStep={(stepIndex, source) => {
                setPlaying(false);
                setStep(stepIndex, source);
              }}
              onSelectFork={selectFork}
              onTogglePlay={() => {
                if (playing) {
                  setPlaying(false);
                  return;
                }
                setStep(base.steps[0]!.stepIndex);
                setPlaying(true);
              }}
              emptyLanes={
                <>
                  No forks of this run yet.{" "}
                  <span className="tt-soft">
                    Press <kbd className="tt-kbd">F</kbd> to fork at step {step}.
                  </span>
                </>
              }
            />
          )}
          <ForkCompare
            base={base}
            lane={lane}
            step={step}
            onStep={(stepIndex) => setStep(stepIndex)}
            tab={tab}
            onTab={setTab}
            evalSide={evalSide}
            onEvalSide={setEvalSide}
            evalQuery={{
              data: evalData,
              loading: evalQuery.isFetching,
              error: evalQuery.error ? errorMessage(evalQuery.error) : null,
            }}
            onFork={() => setPopOpen(true)}
            forkKey={<kbd className="tt-kbd">F</kbd>}
          />
        </div>
        <p className="tt-sr" aria-live="polite">
          {announce}
        </p>
      </>
    ),
  });
}
