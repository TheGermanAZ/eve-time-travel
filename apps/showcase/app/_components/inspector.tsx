"use client";

import type { ForkResponse, TraceRecord } from "eve-time-travel/contracts";
import { Tabs, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { Bug, ChartSpline, FileCode, GitBranch, GitCompareArrows, Pause, Play, RotateCcwClock, SkipBack, SkipForward, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { errorMessage } from "../_lib/api";
import { DEBUGGER_SUBAGENT, STATUS_STYLES, cx, formatTokens, shortId, totalTokens } from "../_lib/format";
import { useTraceDetailQuery } from "../_lib/queries";
import { buildSteps, focusStep, type StepEntry } from "../_lib/steps";
import { type DiffPair, DiffViewer } from "./diff-viewer";
import { EvalExport } from "./eval-modal";
import { ForkDrawer } from "./fork-drawer";
import { RailLegend, RailMap, type Track } from "./rail-map";
import { Readout } from "./readout";
import { ScrubDial } from "./scrub-dial";
import { TokenCurve } from "./token-curve";
import { Badge, Button, ErrorNote, Spinner } from "./ui";
import { Waterfall } from "./waterfall";

type NotebookTab = "step" | "diff" | "tokens" | "eval";

const TAB_CLASS =
  "tt-tab inline-flex min-w-0 items-center justify-center gap-1.5 border-r border-hair px-2 py-2.5 text-[13.5px] font-medium whitespace-nowrap text-ink-muted outline-none transition-colors last:border-r-0 hover:text-ink focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-orange data-selected:bg-sheet data-selected:font-semibold data-selected:text-ink max-[600px]:[&:nth-child(-n+2)]:border-b max-[600px]:[&:nth-child(2)]:border-r-0";

const EMPTY: readonly TraceRecord[] = [];

function newest(traces: readonly TraceRecord[]): TraceRecord | undefined {
  return [...traces].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
}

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

export function Inspector({
  tracesCount,
  tracesLoading,
  tracesError,
  onRefresh,
  selectedId,
  onSelect,
  liveSessionId,
  onAskDebugger,
  askDisabled,
  onReplayChange,
}: {
  readonly tracesCount: number;
  readonly tracesLoading: boolean;
  readonly tracesError: string | null;
  readonly onRefresh: () => void;
  readonly selectedId: string | null;
  readonly onSelect: (sessionId: string) => void;
  readonly liveSessionId: string | undefined;
  readonly onAskDebugger: (trace: TraceRecord) => Promise<void>;
  readonly askDisabled: boolean;
  /** Reports the replayed step (or null when stopped), for the header lamp. */
  readonly onReplayChange?: (step: number | null) => void;
}) {
  const detailQuery = useTraceDetailQuery(selectedId);
  const detail = detailQuery.data && detailQuery.data.trace.sessionId === selectedId ? detailQuery.data : null;
  const selected = detail?.trace ?? null;
  const parentId = selected?.fork?.parentSessionId ?? null;
  const parentQuery = useTraceDetailQuery(parentId);
  const parentDetail = parentQuery.data && parentQuery.data.trace.sessionId === parentId ? parentQuery.data : null;

  // The main line is the base run; a selected fork rides the fork track beside its parent.
  const base: TraceRecord | null = selected ? (selected.fork ? (parentDetail?.trace ?? null) : selected) : null;
  const forks: readonly TraceRecord[] = selected?.fork ? (parentDetail?.forks ?? EMPTY) : (detail?.forks ?? EMPTY);
  const [pickedForkId, setPickedForkId] = useState<string | null>(null);
  const forkTrace: TraceRecord | null = selected?.fork
    ? selected
    : (forks.find((fork) => fork.sessionId === pickedForkId) ?? newest(forks) ?? null);
  const activeTrack: Track = selected?.fork && base ? "fork" : "main";
  const mainTrace = base ?? selected;

  const mainSteps = useMemo(() => (mainTrace ? buildSteps(mainTrace) : []), [mainTrace]);
  const forkSteps = useMemo(() => (forkTrace && base ? buildSteps(forkTrace) : null), [forkTrace, base]);
  const activeSteps = activeTrack === "fork" && forkSteps ? forkSteps : mainSteps;
  const activeTrace = selected;

  // The step stays put across track switches; a different base run starts at its focus step.
  const [selection, setSelection] = useState<{ readonly key: string | null; readonly step: number | null }>({
    key: null,
    step: null,
  });
  const baseKey = mainTrace?.sessionId ?? null;
  const pickedStep = selection.key === baseKey ? selection.step : null;
  const current: StepEntry | undefined =
    activeSteps.find((step) => step.stepIndex === pickedStep) ?? focusStep(activeSteps);
  const position = current?.position ?? 0;
  const setStep = (stepIndex: number) => setSelection({ key: baseKey, step: stepIndex });

  const [tab, setTab] = useState<NotebookTab>("step");
  const [forkStep, setForkStep] = useState<number | null>(null);
  const [asking, setAsking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const reducedMotion = usePrefersReducedMotion();

  useEffect(() => {
    setNotice(null);
    setPlaying(false);
  }, [baseKey]);

  // Replay walks the dial one step at a time and stops at the last step.
  useEffect(() => {
    if (!playing) return;
    if (position >= activeSteps.length - 1) {
      setPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => {
      const next = activeSteps[position + 1];
      if (next) setSelection({ key: baseKey, step: next.stepIndex });
    }, reducedMotion ? 900 : 700);
    return () => window.clearTimeout(timer);
  }, [playing, position, activeSteps, baseKey, reducedMotion]);

  useEffect(() => {
    onReplayChange?.(playing && current ? current.stepIndex : null);
  }, [playing, current, onReplayChange]);

  const stopReplay = () => setPlaying(false);

  function pickStation(track: Track, stepIndex: number) {
    stopReplay();
    setStep(stepIndex);
    if (track !== activeTrack) {
      const target = track === "fork" ? forkTrace : base;
      if (target) onSelect(target.sessionId);
    }
  }

  function switchTrack(track: Track) {
    if (track === activeTrack) return;
    stopReplay();
    const target = track === "fork" ? forkTrace : base;
    if (target) onSelect(target.sessionId);
  }

  const pair: DiffPair | null = base && forkTrace ? { base: base.sessionId, fork: forkTrace.sessionId } : null;

  function handleForked(response: ForkResponse) {
    setForkStep(null);
    setPickedForkId(response.forkedTrace.sessionId);
    setNotice(
      response.mode === "live"
        ? `Live fork ${shortId(response.forkedTrace.sessionId)} started${response.liveDeliveryId ? `, delivery ${shortId(response.liveDeliveryId)}` : ""}.`
        : `Counterfactual fork ${shortId(response.forkedTrace.sessionId)} created.`,
    );
    onSelect(response.forkedTrace.sessionId);
    setTab("diff");
  }

  async function ask() {
    if (!activeTrace) return;
    setAsking(true);
    try {
      await onAskDebugger(activeTrace);
      setNotice(`Sent to ${DEBUGGER_SUBAGENT} in the live session.`);
    } catch (err) {
      setNotice(errorMessage(err));
    } finally {
      setAsking(false);
    }
  }

  const detailError = detailQuery.error ? errorMessage(detailQuery.error) : null;

  if (!selectedId) {
    return (
      <EmptyInspector loading={tracesLoading} error={tracesError} count={tracesCount} onRetry={onRefresh} />
    );
  }
  if (detailError && !selected) {
    return <ErrorNote message={detailError} onRetry={() => void detailQuery.refetch()} />;
  }
  if (!selected || !activeTrace || !mainTrace) {
    return (
      <div className="tt-sheet flex items-center justify-center gap-2 rounded-xl py-20 font-mono text-[13px] text-ink-muted">
        <Spinner /> Loading trace…
      </div>
    );
  }

  const activeTotal = activeSteps.reduce((sum, step) => sum + step.tokens, 0);
  const branchStep = forkTrace?.fork?.branchStepIndex ?? null;
  const caption = forkTrace && base
    ? `Fork ${shortId(forkTrace.sessionId)} leaves the main line at step ${branchStep}.`
    : selected.fork && !base
      ? "Loading the parent run for this fork…"
      : "Each station is one step. Select one, then fork from it.";

  return (
    <section className="space-y-3.5" aria-label="Time-travel inspector">
      <TraceStrip
        trace={activeTrace}
        live={activeTrace.sessionId === liveSessionId}
        refreshing={detailQuery.isFetching}
        asking={asking}
        askDisabled={askDisabled}
        onAsk={() => void ask()}
        onOpenParent={selected.fork ? () => onSelect(selected.fork!.parentSessionId) : undefined}
      />

      {notice ? (
        <div className="flex items-center justify-between gap-3 rounded-lg border border-teal/40 bg-sheet px-3 py-2 text-[13px] text-teal" role="status">
          <span>{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="Dismiss"
            className="rounded p-0.5 text-ink-muted hover:bg-well hover:text-ink"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-3.5 md:grid-cols-[208px_minmax(0,1fr)]">
        <div className="tt-well grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3.5 gap-y-2.5 rounded-xl px-3 pt-3.5 pb-3 md:flex md:flex-col md:items-center">
          <h2 id="tt-dial-label" className="col-span-full self-start text-[13.5px] font-semibold">
            Scrub steps
          </h2>
          <div className="row-span-2">
            <ScrubDial
              steps={activeSteps}
              position={position}
              labelId="tt-dial-label"
              onInteract={stopReplay}
              onChange={(next) => {
                const step = activeSteps[next];
                if (step) setStep(step.stepIndex);
              }}
            />
          </div>
          <div className="grid w-full grid-cols-3 gap-1.5 self-end">
            <button
              type="button"
              className="tt-transport-btn"
              disabled={position <= 0}
              onClick={() => {
                stopReplay();
                const step = activeSteps[position - 1];
                if (step) setStep(step.stepIndex);
              }}
            >
              <SkipBack className="size-3.5" aria-hidden />
              Prev
            </button>
            <button
              type="button"
              className="tt-transport-btn"
              aria-pressed={playing}
              disabled={activeSteps.length < 2}
              onClick={() => {
                if (playing) {
                  setPlaying(false);
                  return;
                }
                const first = activeSteps[0];
                if (first) setStep(first.stepIndex);
                setPlaying(true);
              }}
            >
              {playing ? <Pause className="size-3.5" aria-hidden /> : <Play className="size-3.5" aria-hidden />}
              {playing ? "Pause" : "Replay"}
            </button>
            <button
              type="button"
              className="tt-transport-btn"
              disabled={position >= activeSteps.length - 1}
              onClick={() => {
                stopReplay();
                const step = activeSteps[position + 1];
                if (step) setStep(step.stepIndex);
              }}
            >
              Next
              <SkipForward className="size-3.5" aria-hidden />
            </button>
          </div>
          <p className="self-start text-[12.5px] text-ink-muted md:self-stretch md:text-center">
            Drag, scroll, or use arrow keys.
          </p>
        </div>

        <section className="tt-sheet flex min-w-0 flex-col gap-2 rounded-xl px-3.5 pt-3.5 pb-2.5" aria-labelledby="tt-rail-head">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <div className="min-w-0">
              <h2 id="tt-rail-head" className="text-[15px] font-semibold">
                Run map
              </h2>
              <p className="text-[13px] text-ink-muted">{caption}</p>
            </div>
            <div className="inline-flex max-w-full overflow-hidden rounded-lg border border-rule" role="group" aria-label="Track">
              <TrackButton
                pressed={activeTrack === "main"}
                swatch="bg-teal"
                label={shortId(mainTrace.sessionId)}
                onClick={() => switchTrack("main")}
              />
              <TrackButton
                pressed={activeTrack === "fork"}
                swatch="bg-olive"
                label={forkTrace && base ? shortId(forkTrace.sessionId) : "no fork"}
                disabled={!forkTrace || !base}
                title={forkTrace ? `Show ${forkTrace.sessionId}` : "Create a fork first"}
                onClick={() => switchTrack("fork")}
              />
            </div>
          </div>
          <RailMap
            mainSteps={mainSteps}
            forkSteps={forkSteps}
            branchStep={forkSteps ? branchStep : null}
            ghostBranchStep={current?.stepIndex ?? null}
            mainLabel={mainTrace.sessionId}
            forkLabel={forkTrace?.sessionId ?? null}
            activeTrack={activeTrack}
            selectedStep={current?.stepIndex ?? null}
            onPick={pickStation}
          />
          <RailLegend />
        </section>
      </div>

      <Readout step={current} count={activeSteps.length} sessionId={activeTrace.sessionId} totalTokens={activeTotal} />

      <Tabs value={tab} onValueChange={(next) => setTab((next ?? "step") as NotebookTab)} className="tt-sheet overflow-hidden rounded-xl">
        <TabsList aria-label="Lab notebook" className="grid grid-cols-2 border-b border-hair bg-stage min-[601px]:grid-cols-4">
          <TabsTab value="step" className={TAB_CLASS}>
            <GitBranch className="size-[15px]" aria-hidden /> Step and fork
          </TabsTab>
          <TabsTab value="diff" className={TAB_CLASS}>
            <GitCompareArrows className="size-[15px]" aria-hidden /> Trajectory diff
          </TabsTab>
          <TabsTab value="tokens" className={TAB_CLASS}>
            <ChartSpline className="size-[15px]" aria-hidden /> Token curve
          </TabsTab>
          <TabsTab value="eval" className={TAB_CLASS}>
            <FileCode className="size-[15px]" aria-hidden /> Eval export
          </TabsTab>
        </TabsList>

        <TabsPanel value="step" className="p-4 outline-none">
          <StepPanel
            trace={activeTrace}
            step={current}
            forks={forks}
            forkTrace={forkTrace}
            activeTrack={activeTrack}
            onSelectStep={(stepIndex) => {
              stopReplay();
              setStep(stepIndex);
            }}
            onFork={(stepIndex) => setForkStep(stepIndex)}
            onShowFork={(sessionId) => {
              setPickedForkId(sessionId);
              onSelect(sessionId);
            }}
            onShowMain={base ? () => onSelect(base.sessionId) : undefined}
            onDiff={(sessionId) => {
              setPickedForkId(sessionId);
              if (activeTrack === "fork") onSelect(sessionId);
              setTab("diff");
            }}
          />
        </TabsPanel>

        <TabsPanel value="diff" className="p-4 outline-none">
          <DiffViewer
            pair={pair}
            selectedStep={current?.stepIndex ?? null}
            onSelectStep={(stepIndex) => {
              stopReplay();
              setStep(stepIndex);
            }}
            onCreateFork={current ? () => setForkStep(current.stepIndex) : undefined}
            createForkStep={current?.stepIndex ?? null}
          />
        </TabsPanel>

        <TabsPanel value="tokens" className="p-4 outline-none">
          <TokenCurve
            trace={activeTrace}
            selectedStep={current?.stepIndex ?? null}
            onSelectStep={(stepIndex) => {
              stopReplay();
              setStep(stepIndex);
            }}
          />
        </TabsPanel>

        <TabsPanel value="eval" className="p-4 outline-none">
          <EvalExport sessionId={activeTrace.sessionId} />
        </TabsPanel>
      </Tabs>

      <ForkDrawer trace={activeTrace} step={forkStep} onClose={() => setForkStep(null)} onForked={handleForked} />
    </section>
  );
}

function TrackButton({
  pressed,
  swatch,
  label,
  disabled,
  title,
  onClick,
}: {
  readonly pressed: boolean;
  readonly swatch: string;
  readonly label: string;
  readonly disabled?: boolean;
  readonly title?: string;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      disabled={disabled}
      title={title}
      onClick={onClick}
      className={cx(
        "inline-flex min-w-0 items-center gap-1.5 px-2.5 py-1.5 font-mono text-[12.5px] [&+&]:border-l [&+&]:border-rule",
        pressed ? "bg-ink text-sheet" : "bg-transparent text-ink hover:bg-stage",
        disabled && "cursor-not-allowed bg-stage text-ink-muted hover:bg-stage",
      )}
    >
      <span className={cx("h-1 w-3.5 shrink-0 rounded-sm", swatch)} aria-hidden />
      <span className="truncate">{label}</span>
    </button>
  );
}

function TraceStrip({
  trace,
  live,
  refreshing,
  asking,
  askDisabled,
  onAsk,
  onOpenParent,
}: {
  readonly trace: TraceRecord;
  readonly live: boolean;
  readonly refreshing: boolean;
  readonly asking: boolean;
  readonly askDisabled: boolean;
  readonly onAsk: () => void;
  readonly onOpenParent?: () => void;
}) {
  const failed = trace.toolCalls.filter((call) => call.status === "failed").length;
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="truncate text-[17px] font-semibold tracking-tight">{trace.title}</h2>
          {live ? <Badge className="border-teal/50 text-teal">live</Badge> : null}
          {trace.isSample ? <Badge className="border-orange/50 text-orange-t">sample</Badge> : null}
          {refreshing ? <Spinner /> : null}
        </div>
        <p className="mt-0.5 font-mono text-[12.5px] text-ink-muted [overflow-wrap:anywhere]">
          {trace.sessionId} · {trace.model} ·{" "}
          <span className={STATUS_STYLES[trace.status].text}>{trace.status}</span> · {formatTokens(totalTokens(trace))} tokens
          {failed ? ` · ${failed} failed` : ""}
        </p>
        {trace.fork ? (
          <p className="mt-0.5 font-mono text-[12.5px] text-olive">
            Forked from{" "}
            <button type="button" onClick={onOpenParent} className="text-olive underline underline-offset-2 hover:text-ink">
              {shortId(trace.fork.parentSessionId)}
            </button>{" "}
            at step {trace.fork.branchStepIndex}
          </p>
        ) : null}
      </div>
      <Button
        size="sm"
        variant="secondary"
        loading={asking}
        disabled={askDisabled}
        title={askDisabled ? "The live session is catching up" : "Ask the debugger subagent about this trace"}
        icon={<Bug className="size-3.5" aria-hidden />}
        onClick={onAsk}
      >
        Ask the debugger
      </Button>
    </div>
  );
}

function StepPanel({
  trace,
  step,
  forks,
  forkTrace,
  activeTrack,
  onSelectStep,
  onFork,
  onShowFork,
  onShowMain,
  onDiff,
}: {
  readonly trace: TraceRecord;
  readonly step: StepEntry | undefined;
  readonly forks: readonly TraceRecord[];
  readonly forkTrace: TraceRecord | null;
  readonly activeTrack: Track;
  readonly onSelectStep: (stepIndex: number) => void;
  readonly onFork: (stepIndex: number) => void;
  readonly onShowFork: (sessionId: string) => void;
  readonly onShowMain?: () => void;
  readonly onDiff: (sessionId: string) => void;
}) {
  const call = step?.calls[0];
  return (
    <div className="space-y-4">
      {step ? (
        <div>
          <h3 className="text-[15px] font-semibold">
            Step {step.stepIndex}: {step.name}
          </h3>
          <p className="mt-0.5 max-w-[70ch] text-[13.5px] text-ink-muted">{step.summary}</p>
          <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="min-w-0">
              <h4 className="mb-1 text-[12.5px] font-semibold text-ink-muted">Input</h4>
              <pre className="tt-code max-h-56 overflow-auto">{step.input || "No tool input at this step."}</pre>
            </div>
            <div className="min-w-0">
              <h4 className="mb-1 text-[12.5px] font-semibold text-ink-muted">Output</h4>
              <pre className={cx("tt-code max-h-56 overflow-auto", step.failed && "text-ruby")}>
                {step.output || "No tool output at this step."}
              </pre>
            </div>
          </div>
        </div>
      ) : (
        <p className="text-[13.5px] text-ink-muted">This run has no steps yet.</p>
      )}

      {step ? (
        <div className="grid grid-cols-1 gap-x-4 gap-y-3 border-t border-dashed border-rule pt-3.5 sm:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-2">
            <h4 className="text-[12.5px] font-semibold text-ink-muted">Counterfactual at step {step.stepIndex}</h4>
            <p className="text-[12.5px] text-ink-muted">
              Replace this step&apos;s output, steer the model, or swap models, then rerun from here. Simulated by
              default, so no tokens are spent.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="go" icon={<GitBranch className="size-3.5" aria-hidden />} onClick={() => onFork(step.stepIndex)}>
                Create fork at step {step.stepIndex}
              </Button>
              {activeTrack === "fork" && onShowMain ? (
                <Button variant="secondary" icon={<RotateCcwClock className="size-3.5" aria-hidden />} onClick={onShowMain}>
                  Show main line
                </Button>
              ) : null}
            </div>
          </div>
          <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-[13px]">
            <dt className="text-ink-muted">Tool</dt>
            <dd className="m-0 font-mono [overflow-wrap:anywhere]">{call?.name ?? "none (model step)"}</dd>
            <dt className="text-ink-muted">Session</dt>
            <dd className="m-0 font-mono [overflow-wrap:anywhere]">{trace.sessionId}</dd>
            <dt className="text-ink-muted">Status</dt>
            <dd className={cx("m-0 font-mono", STATUS_STYLES[step.status].text)}>{step.status}</dd>
            {trace.fork ? (
              <>
                <dt className="text-ink-muted">Fork mode</dt>
                <dd className="m-0 font-mono [overflow-wrap:anywhere]">
                  {trace.fork.modelOverride ? `model ${trace.fork.modelOverride}` : null}
                  {trace.fork.overrideToolName ? `override ${trace.fork.overrideToolName}` : null}
                  {trace.fork.injectedSteering ? " steered" : null}
                  {!trace.fork.modelOverride && !trace.fork.overrideToolName && !trace.fork.injectedSteering ? "replay" : null}
                </dd>
              </>
            ) : null}
          </dl>
        </div>
      ) : null}

      {forks.length > 0 ? (
        <div className="space-y-1.5">
          <h4 className="text-[12.5px] font-semibold text-ink-muted">
            Forks of this run ({forks.length})
          </h4>
          <ul className="divide-y divide-hair overflow-hidden rounded-lg border border-hair">
            {forks.map((fork) => {
              const onTrack = fork.sessionId === forkTrace?.sessionId;
              return (
                <li key={fork.sessionId} className={cx("flex flex-wrap items-center gap-3 px-3 py-2", onTrack && "bg-stage")}>
                  <span className={cx("size-2 shrink-0 rounded-full", STATUS_STYLES[fork.status].dot)} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13.5px] text-ink">{fork.title}</div>
                    <div className="truncate font-mono text-[12px] text-ink-muted">
                      at step {fork.fork?.branchStepIndex ?? "?"}
                      {fork.fork?.modelOverride ? `, ${fork.fork.modelOverride}` : ""}
                      {fork.fork?.overrideToolName ? `, override ${fork.fork.overrideToolName}` : ""}
                      {fork.fork?.injectedSteering ? ", steered" : ""}, {fork.status}
                    </div>
                  </div>
                  <Button size="sm" variant="secondary" icon={<GitCompareArrows className="size-3.5" aria-hidden />} onClick={() => onDiff(fork.sessionId)}>
                    Diff
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={activeTrack === "fork" && onTrack}
                    onClick={() => onShowFork(fork.sessionId)}
                  >
                    {activeTrack === "fork" && onTrack ? "On the map" : "Show fork"}
                  </Button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      <div className="space-y-1.5">
        <h4 className="text-[12.5px] font-semibold text-ink-muted">Span waterfall</h4>
        <Waterfall trace={trace} selectedStep={step?.stepIndex ?? null} onSelectStep={onSelectStep} />
      </div>
    </div>
  );
}

function EmptyInspector({
  loading,
  error,
  count,
  onRetry,
}: {
  readonly loading: boolean;
  readonly error: string | null;
  readonly count: number;
  readonly onRetry: () => void;
}) {
  if (error) return <ErrorNote message={error} onRetry={onRetry} />;
  return (
    <div className="tt-sheet flex flex-col items-center justify-center rounded-xl px-8 py-16 text-center">
      <div className="tt-well mb-4 flex size-14 items-center justify-center rounded-xl">
        {loading ? <Spinner className="size-6" /> : <RotateCcwClock className="size-6 text-ink-muted" aria-hidden />}
      </div>
      <p className="text-[15px] font-semibold">{loading ? "Loading traces…" : count === 0 ? "No traces yet" : "Pick a run to time-travel"}</p>
      <p className="mt-1 max-w-sm text-[13.5px] leading-relaxed text-ink-muted">
        Run a scenario in the live session. Each turn becomes a trace you can scrub, fork, diff, and export as an
        eve eval.
      </p>
    </div>
  );
}
