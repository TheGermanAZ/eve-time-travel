"use client";

import type { ForkResponse, TraceRecord, TraceStorageMode } from "eve-time-travel/contracts";
import {
  Bug,
  Cloud,
  Coins,
  Database,
  FileCode,
  Gauge,
  GitBranch,
  GitCompareArrows,
  HardDrive,
  RefreshCw,
  RotateCcwClock,
  Sparkles,
  Workflow,
} from "lucide-react";
import { Tabs, TabsIndicator, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { useEffect, useMemo, useState } from "react";
import { errorMessage } from "../_lib/api";
import {
  DEBUGGER_SUBAGENT,
  STATUS_STYLES,
  cx,
  formatBytes,
  formatDuration,
  formatRelative,
  formatTokens,
  shortId,
  totalTokens,
} from "../_lib/format";
import { buildTraceReportSpec } from "../_lib/gen-ui";
import { useDiffQuery, useTraceDetailQuery } from "../_lib/queries";
import { type DiffPair, DiffViewer } from "./diff-viewer";
import { EvalModal } from "./eval-modal";
import { ForkDrawer } from "./fork-drawer";
import { GenUiRenderer } from "./gen-ui-renderer";
import { TokenCurve } from "./token-curve";
import { Badge, Button, ErrorNote, SectionHeader, Spinner, Stat } from "./ui";
import { Waterfall } from "./waterfall";

type InspectorTab = "waterfall" | "diff" | "report";

const TAB_CLASS =
  "relative z-10 inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 font-mono text-[11px] text-ink-faint outline-none transition-colors hover:text-ink focus-visible:ring-2 focus-visible:ring-brand/70 data-selected:text-ink";

/** The diff to show when the user hasn't picked one: a fork against its parent, or a trace against its newest fork. */
function defaultPairFor(trace: TraceRecord, forks: readonly TraceRecord[]): DiffPair | null {
  if (trace.fork) return { base: trace.fork.parentSessionId, fork: trace.sessionId };
  const newest = [...forks].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
  return newest ? { base: trace.sessionId, fork: newest.sessionId } : null;
}

export function Inspector({
  traces,
  storage,
  loading,
  error,
  onRefresh,
  selectedId,
  onSelect,
  liveSessionId,
  onAskDebugger,
  askDisabled,
}: {
  readonly traces: readonly TraceRecord[];
  readonly storage: TraceStorageMode | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onRefresh: () => void;
  readonly selectedId: string | null;
  readonly onSelect: (sessionId: string) => void;
  readonly liveSessionId: string | undefined;
  readonly onAskDebugger: (trace: TraceRecord) => Promise<void>;
  readonly askDisabled: boolean;
}) {
  const detailQuery = useTraceDetailQuery(selectedId);
  const [tab, setTab] = useState<InspectorTab>("waterfall");
  const [selectedStep, setSelectedStep] = useState<number | null>(null);
  const [forkStep, setForkStep] = useState<number | null>(null);
  const [pickedPair, setPickedPair] = useState<DiffPair | null>(null);
  const [evalSession, setEvalSession] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setSelectedStep(null);
    setNotice(null);
  }, [selectedId]);

  const detail = detailQuery.data;
  const trace = detail && detail.trace.sessionId === selectedId ? detail.trace : null;
  const forks = useMemo(() => (detail && detail.trace.sessionId === selectedId ? detail.forks : []), [detail, selectedId]);
  const detailError = detailQuery.error ? errorMessage(detailQuery.error) : null;

  const pair = useMemo(() => {
    if (!trace) return null;
    if (pickedPair && (pickedPair.base === trace.sessionId || pickedPair.fork === trace.sessionId)) return pickedPair;
    return defaultPairFor(trace, forks);
  }, [trace, forks, pickedPair]);

  // Shares the Diff tab's cache entry, so the report and the diff never fetch twice.
  const diffQuery = useDiffQuery(pair?.base ?? null, pair?.fork ?? null);
  const pairDiff =
    diffQuery.data && pair && diffQuery.data.baseSessionId === pair.base && diffQuery.data.forkSessionId === pair.fork
      ? diffQuery.data
      : null;
  const reportSpec = useMemo(() => (trace ? buildTraceReportSpec(trace, pairDiff) : null), [trace, pairDiff]);

  function showDiff(next: DiffPair) {
    setPickedPair(next);
    setTab("diff");
  }

  function handleForked(response: ForkResponse) {
    if (!trace) return;
    setForkStep(null);
    setNotice(
      response.mode === "live"
        ? `Live fork ${shortId(response.forkedTrace.sessionId)} started${response.liveDeliveryId ? ` · delivery ${shortId(response.liveDeliveryId)}` : ""}.`
        : `Counterfactual fork ${shortId(response.forkedTrace.sessionId)} created.`,
    );
    showDiff({ base: trace.sessionId, fork: response.forkedTrace.sessionId });
  }

  async function ask() {
    if (!trace) return;
    setAsking(true);
    try {
      await onAskDebugger(trace);
      setNotice(`Sent to ${DEBUGGER_SUBAGENT} in the live chat →`);
    } catch (err) {
      setNotice(errorMessage(err));
    } finally {
      setAsking(false);
    }
  }

  return (
    <section className="flex h-full min-h-0 flex-col bg-canvas" aria-label="Time-travel inspector">
      <SectionHeader
        icon={<RotateCcwClock className="size-4" />}
        title="Time-Travel Inspector"
        meta={`${traces.length} traces`}
        actions={
          <>
            <StorageBadge storage={storage} />
            <Button
              size="sm"
              variant="ghost"
              aria-label="Refresh traces"
              loading={loading}
              icon={<RefreshCw className="size-3.5" />}
              onClick={onRefresh}
            >
              Refresh
            </Button>
          </>
        }
      />

      <SessionSelector
        traces={traces}
        selectedId={selectedId}
        onSelect={onSelect}
        liveSessionId={liveSessionId}
        loading={loading}
        error={error}
        onRetry={onRefresh}
      />

      <div className="min-h-0 flex-1 overflow-y-auto">
        {!selectedId ? (
          <EmptyInspector />
        ) : detailError && !trace ? (
          <div className="p-4">
            <ErrorNote message={detailError} onRetry={() => void detailQuery.refetch()} />
          </div>
        ) : !trace ? (
          <div className="flex items-center justify-center gap-2 py-20 font-mono text-xs text-ink-faint">
            <Spinner /> Loading trace…
          </div>
        ) : (
          <div className="space-y-5 p-4">
            <TraceHeader
              trace={trace}
              refreshing={detailQuery.isFetching}
              asking={asking}
              askDisabled={askDisabled}
              onAsk={() => void ask()}
              onExport={() => setEvalSession(trace.sessionId)}
              onDiffParent={
                trace.fork ? () => showDiff({ base: trace.fork!.parentSessionId, fork: trace.sessionId }) : undefined
              }
              onOpenParent={trace.fork ? () => onSelect(trace.fork!.parentSessionId) : undefined}
            />
            {notice ? (
              <div className="flex items-center justify-between rounded-md border border-brand/30 bg-brand-soft px-3 py-1.5 font-mono text-[11px] text-sky-200">
                <span>{notice}</span>
                <button type="button" onClick={() => setNotice(null)} className="text-ink-faint hover:text-ink">
                  dismiss
                </button>
              </div>
            ) : null}

            <Tabs value={tab} onValueChange={(next) => setTab((next ?? "waterfall") as InspectorTab)} className="space-y-4">
              <TabsList aria-label="Inspector views" className="relative flex w-fit gap-0.5 rounded-lg border border-hairline bg-surface p-0.5">
                <TabsIndicator
                  className="absolute top-(--active-tab-top) left-(--active-tab-left) h-(--active-tab-height) w-(--active-tab-width) rounded-md bg-raised transition-[left,width] duration-200 ease-out motion-reduce:transition-none"
                />
                <TabsTab value="waterfall" className={TAB_CLASS}>
                  <Workflow className="size-3.5" /> Waterfall
                </TabsTab>
                <TabsTab value="diff" className={TAB_CLASS}>
                  <GitCompareArrows className="size-3.5" /> Diff
                  {pair ? <span className="size-1.5 rounded-full bg-violet-400" aria-hidden /> : null}
                </TabsTab>
                <TabsTab value="report" className={TAB_CLASS}>
                  <Sparkles className="size-3.5" /> Generative Report
                </TabsTab>
              </TabsList>

              <TabsPanel value="waterfall" className="space-y-5 outline-none">
                <Panel title="Context token curve" icon={<Gauge className="size-3.5" />}>
                  <TokenCurve trace={trace} selectedStep={selectedStep} onSelectStep={setSelectedStep} />
                </Panel>

                <Panel title="Step waterfall" icon={<Workflow className="size-3.5" />}>
                  <Waterfall trace={trace} selectedStep={selectedStep} onSelectStep={setSelectedStep} onFork={setForkStep} />
                </Panel>

                <Panel
                  title="Counterfactual forks"
                  icon={<GitBranch className="size-3.5" />}
                  meta={`${forks.length} branch${forks.length === 1 ? "" : "es"}`}
                >
                  {forks.length === 0 ? (
                    <p className="font-mono text-[11px] text-ink-faint">
                      No forks yet. Select a step and choose <span className="text-ink-muted">Fork from Step N</span> to
                      branch this trajectory.
                    </p>
                  ) : (
                    <ul className="divide-y divide-hairline overflow-hidden rounded-md border border-hairline">
                      {forks.map((fork) => (
                        <li key={fork.sessionId} className="flex items-center gap-3 px-3 py-2">
                          <span className={cx("size-1.5 shrink-0 rounded-full", STATUS_STYLES[fork.status].dot)} />
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-xs text-ink">{fork.title}</div>
                            <div className="truncate font-mono text-[10px] text-ink-faint">
                              @ step {fork.fork?.branchStepIndex ?? "?"}
                              {fork.fork?.modelOverride ? ` · ${fork.fork.modelOverride}` : ""}
                              {fork.fork?.overrideToolName ? ` · override ${fork.fork.overrideToolName}` : ""}
                              {fork.fork?.injectedSteering ? " · steered" : ""} · {formatTokens(totalTokens(fork))} tok
                            </div>
                          </div>
                          <Button
                            size="sm"
                            icon={<GitCompareArrows className="size-3.5" />}
                            onClick={() => showDiff({ base: trace.sessionId, fork: fork.sessionId })}
                          >
                            Diff
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => onSelect(fork.sessionId)}>
                            Open
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </Panel>
              </TabsPanel>

              <TabsPanel value="diff" className="outline-none">
                <Panel title="Trajectory diff" icon={<GitCompareArrows className="size-3.5" />}>
                  <DiffViewer pair={pair} />
                </Panel>
              </TabsPanel>

              <TabsPanel value="report" className="outline-none">
                <Panel
                  title="Generative report"
                  icon={<Sparkles className="size-3.5" />}
                  meta={pairDiff ? `with diff vs ${shortId(pair?.fork === trace.sessionId ? pair.base : (pair?.fork ?? ""))}` : "json-render · shadcn"}
                >
                  {reportSpec ? <GenUiRenderer spec={reportSpec} /> : null}
                </Panel>
              </TabsPanel>
            </Tabs>
          </div>
        )}
      </div>

      {trace ? <ForkDrawer trace={trace} step={forkStep} onClose={() => setForkStep(null)} onForked={handleForked} /> : null}
      <EvalModal sessionId={evalSession} onClose={() => setEvalSession(null)} />
    </section>
  );
}

function StorageBadge({ storage }: { readonly storage: TraceStorageMode | null }) {
  if (!storage) return null;
  return storage === "vercel-blob" ? (
    <Badge className="border-brand/40 text-sky-300" title="Traces persisted to Vercel Blob">
      <Cloud className="size-3" /> vercel blob
    </Badge>
  ) : (
    <Badge title="Traces persisted to the local .data directory">
      <HardDrive className="size-3" /> local fs
    </Badge>
  );
}

function SessionSelector({
  traces,
  selectedId,
  onSelect,
  liveSessionId,
  loading,
  error,
  onRetry,
}: {
  readonly traces: readonly TraceRecord[];
  readonly selectedId: string | null;
  readonly onSelect: (sessionId: string) => void;
  readonly liveSessionId: string | undefined;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onRetry: () => void;
}) {
  return (
    <div className="border-b border-hairline">
      {error ? (
        <div className="px-4 py-2">
          <ErrorNote message={error} onRetry={onRetry} />
        </div>
      ) : null}
      <div role="listbox" aria-label="Traces" className="max-h-[208px] overflow-y-auto">
        {traces.length === 0 && !error ? (
          <div className="flex items-center gap-2 px-4 py-5 font-mono text-[11px] text-ink-faint">
            {loading ? (
              <>
                <Spinner /> Loading traces…
              </>
            ) : (
              <>
                <Database className="size-3.5" /> No traces yet. Run a scenario on the left.
              </>
            )}
          </div>
        ) : (
          traces.map((trace) => {
            const selected = trace.sessionId === selectedId;
            const live = trace.sessionId === liveSessionId;
            return (
              <button
                key={trace.sessionId}
                type="button"
                role="option"
                aria-selected={selected}
                onClick={() => onSelect(trace.sessionId)}
                className={cx(
                  "grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-l-2 px-4 py-2 text-left transition-colors",
                  selected ? "border-l-brand bg-brand-soft" : "border-l-transparent hover:bg-surface",
                )}
              >
                <div className="min-w-0">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className={cx("size-1.5 shrink-0 rounded-full", STATUS_STYLES[trace.status].dot)} />
                    <span className="truncate text-[13px] text-ink">{trace.title}</span>
                    {live ? <Badge className="border-emerald-500/50 text-emerald-300">live</Badge> : null}
                    {trace.isSample ? <Badge className="border-amber-500/50 text-amber-300">sample</Badge> : null}
                    {trace.fork ? (
                      <Badge className="border-violet-500/40 text-violet-300">
                        fork @{trace.fork.branchStepIndex}
                      </Badge>
                    ) : null}
                    {trace.scenarioTag ? <Badge>{trace.scenarioTag}</Badge> : null}
                  </div>
                  <div className="mt-0.5 truncate pl-3 font-mono text-[10px] text-ink-faint">
                    {shortId(trace.sessionId)} · {trace.model} · {formatRelative(trace.updatedAt)}
                  </div>
                </div>
                <div className="tabular flex shrink-0 items-center gap-3 font-mono text-[10px] text-ink-muted">
                  <span className="flex items-center gap-1" title="Total tokens">
                    <Coins className="size-3 text-ink-faint" />
                    {formatTokens(totalTokens(trace))}
                  </span>
                  <span className="w-12 text-right" title="Duration">
                    {formatDuration(trace.totalDurationMs)}
                  </span>
                  <span className={cx("w-16 text-right", STATUS_STYLES[trace.status].text)}>{trace.status}</span>
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}

function TraceHeader({
  trace,
  refreshing,
  asking,
  askDisabled,
  onAsk,
  onExport,
  onDiffParent,
  onOpenParent,
}: {
  readonly trace: TraceRecord;
  readonly refreshing: boolean;
  readonly asking: boolean;
  readonly askDisabled: boolean;
  readonly onAsk: () => void;
  readonly onExport: () => void;
  readonly onDiffParent?: () => void;
  readonly onOpenParent?: () => void;
}) {
  const toolCount = trace.toolCalls.length;
  const failed = trace.toolCalls.filter((call) => call.status === "failed").length;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="truncate text-base font-semibold tracking-tight">{trace.title}</h3>
            {refreshing ? <Spinner /> : null}
          </div>
          <div className="mt-0.5 truncate font-mono text-[11px] text-ink-faint">
            {trace.sessionId} · {trace.agentName} · {trace.model}
          </div>
          {trace.fork ? (
            <div className="mt-1 font-mono text-[11px] text-violet-300">
              forked from{" "}
              <button type="button" onClick={onOpenParent} className="underline underline-offset-2 hover:text-violet-200">
                {shortId(trace.fork.parentSessionId)}
              </button>{" "}
              @ step {trace.fork.branchStepIndex}
            </div>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {onDiffParent ? (
            <Button size="sm" icon={<GitCompareArrows className="size-3.5" />} onClick={onDiffParent}>
              Diff vs parent
            </Button>
          ) : null}
          <Button size="sm" icon={<FileCode className="size-3.5" />} onClick={onExport}>
            Export eve eval
          </Button>
          <Button
            size="sm"
            variant="primary"
            loading={asking}
            disabled={askDisabled}
            title={askDisabled ? "The live session is catching up" : "Ask the debugger subagent about this trace"}
            icon={<Bug className="size-3.5" />}
            onClick={onAsk}
          >
            Ask {DEBUGGER_SUBAGENT}
          </Button>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        <Stat label="status" value={<span className={STATUS_STYLES[trace.status].text}>{trace.status}</span>} />
        <Stat label="tokens in / out" value={`${formatTokens(trace.totalTokensIn)} / ${formatTokens(trace.totalTokensOut)}`} />
        <Stat label="duration" value={formatDuration(trace.totalDurationMs)} />
        <Stat label="tool calls" value={`${toolCount}${failed ? ` · ${failed} failed` : ""}`} tone={failed ? "bad" : "neutral"} />
        <Stat
          label="code mode saved"
          value={trace.codeModeSavedBytes > 0 ? formatBytes(trace.codeModeSavedBytes) : "—"}
          tone={trace.codeModeSavedBytes > 0 ? "good" : "neutral"}
        />
      </div>
    </div>
  );
}

function Panel({
  title,
  icon,
  meta,
  children,
}: {
  readonly title: string;
  readonly icon: React.ReactNode;
  readonly meta?: string;
  readonly children: React.ReactNode;
}) {
  return (
    <section className="rounded-lg border border-hairline bg-surface p-3.5">
      <div className="mb-3 flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-ink-faint">
        {icon}
        <span className="text-ink-muted">{title}</span>
        {meta ? <span className="ml-auto normal-case tracking-normal">{meta}</span> : null}
      </div>
      {children}
    </section>
  );
}

function EmptyInspector() {
  return (
    <div className="flex h-full flex-col items-center justify-center px-8 py-16 text-center">
      <div className="grid-backdrop mb-4 flex size-14 items-center justify-center rounded-xl border border-hairline">
        <RotateCcwClock className="size-6 text-ink-muted" />
      </div>
      <p className="text-sm font-medium">Select a trace to time-travel</p>
      <p className="mt-1 max-w-sm text-xs leading-relaxed text-ink-faint">
        Scrub the step waterfall and token curve, fork any step with a different tool output, steering message, or
        model, diff the trajectories, and export the run as a regression eval.
      </p>
    </div>
  );
}
