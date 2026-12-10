"use client";

import { activeTurn } from "eve/events";
import { useEveAgent } from "eve/react";
import { createAgent, registerTools } from "@ui-sdk/react/agent";
import type { TraceRecord } from "eve-time-travel/contracts";
import { Cloud, HardDrive, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "../_lib/api";
import { DEBUGGER_SUBAGENT, formatRelative, shortId } from "../_lib/format";
import { useInvalidateTraces, useTracesQuery } from "../_lib/queries";
import { runOutcome } from "../_lib/steps";
import { AgentPane } from "./agent-pane";
import { TraceBriefing } from "./briefing";
import { Inspector } from "./inspector";
import { Button, Lamp, StationGlyph } from "./ui";

/**
 * Rewrites query params without going through the Next.js router: Next patches
 * `window.history`, and a router navigation would remount `useEveAgent` mid-reply.
 */
function replaceQuery(update: Record<string, string | undefined>) {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(update)) {
    if (value === undefined) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  const next = `${url.pathname}${url.search}${url.hash}`;
  if (next !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
    History.prototype.replaceState.call(window.history, window.history.state, "", next);
  }
}

// The extension persists a trace when a turn settles; give the write a moment before re-reading.
const SETTLE_REFRESH_DELAYS_MS = [250, 1500, 4000] as const;

type UiAgent = ReturnType<typeof createAgent>;
let uiAgent: UiAgent | undefined;

/**
 * One ui-sdk agent bridge per page (it has no destroy, so StrictMode's double effects must not
 * create two). A step on a control marked `data-agent-confirm`, like the fork drawer's
 * "Execute live" switch, always waits for the person.
 */
function getUiAgent(): UiAgent {
  uiAgent ??= createAgent({ allow: (step) => !step.confirm });
  return uiAgent;
}

/** Lets a browser agent (WebMCP) read and drive the inspector's ui-sdk components while the workbench is mounted. */
function useUiAgentBridge() {
  useEffect(() => registerTools(getUiAgent(), { allow: (step) => !step.confirm }), []);
}

function ensureDemoVisitorCookie() {
  if (typeof document === "undefined") return;
  if (/(?:^|;\s*)eve_tt_demo=[A-Za-z0-9_-]{8,64}(?:;|$)/.test(document.cookie)) return;
  const id = `visitor_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
  document.cookie = `eve_tt_demo=${id}; Path=/; Max-Age=2592000; SameSite=Lax`;
}

const EMPTY_TRACES: readonly TraceRecord[] = [];

export function Workbench({
  initialSessionId,
  initialTraceId,
}: {
  readonly initialSessionId?: string;
  readonly initialTraceId?: string;
}) {
  ensureDemoVisitorCookie();
  useUiAgentBridge();
  const tracesQuery = useTracesQuery();
  const invalidateTraces = useInvalidateTraces();
  const traces: readonly TraceRecord[] = tracesQuery.data?.traces ?? EMPTY_TRACES;
  const storage = tracesQuery.data?.storage ?? null;
  const tracesError = tracesQuery.error ? errorMessage(tracesQuery.error) : null;
  const [selectedId, setSelectedId] = useState<string | null>(initialTraceId ?? null);
  const userPicked = useRef(initialTraceId !== undefined);
  const timers = useRef<number[]>([]);

  const refreshTraces = useCallback(() => {
    void tracesQuery.refetch();
  }, [tracesQuery.refetch]);

  // A settled turn rewrites the live trace (and any diff or eval built from it): mark every time-travel query stale.
  const scheduleSettledRefresh = useCallback(() => {
    for (const id of timers.current) window.clearTimeout(id);
    timers.current = SETTLE_REFRESH_DELAYS_MS.map((delay) => window.setTimeout(() => void invalidateTraces(), delay));
  }, [invalidateTraces]);

  useEffect(() => {
    const pending = timers;
    return () => {
      // Read at unmount: each settle replaces the array with that turn's timers.
      for (const id of pending.current) window.clearTimeout(id);
    };
  }, []);

  const agent = useEveAgent({
    initialSession: initialSessionId ? { sessionId: initialSessionId, streamIndex: 0 } : undefined,
    resume: initialSessionId !== undefined,
    onSessionChange: (session) => {
      if (session?.sessionId) replaceQuery({ session: session.sessionId });
    },
    onFinish: () => scheduleSettledRefresh(),
  });

  // Belt and braces: also refresh when the hook's own status drops back to idle (covers resumed turns).
  const previousStatus = useRef(agent.status);
  useEffect(() => {
    if (previousStatus.current !== "idle" && agent.status === "idle") scheduleSettledRefresh();
    previousStatus.current = agent.status;
  }, [agent.status, scheduleSettledRefresh]);

  const liveSessionId = agent.session?.sessionId;

  // Follow the live session's trace until the user picks one; otherwise fall back to the newest trace.
  useEffect(() => {
    if (traces.length === 0) return;
    const liveTrace = liveSessionId ? traces.find((trace) => trace.sessionId === liveSessionId) : undefined;
    if (!userPicked.current && liveTrace && selectedId !== liveTrace.sessionId) {
      setSelectedId(liveTrace.sessionId);
      return;
    }
    if (selectedId === null || !traces.some((trace) => trace.sessionId === selectedId)) {
      if (selectedId !== null && userPicked.current) return; // A fork may not be listed yet; keep it.
      setSelectedId((liveTrace ?? traces[0])!.sessionId);
    }
  }, [traces, liveSessionId, selectedId]);

  const selectTrace = useCallback((sessionId: string) => {
    userPicked.current = true;
    setSelectedId(sessionId);
    replaceQuery({ trace: sessionId });
  }, []);

  const startNewSession = useCallback(() => {
    agent.newSession();
    userPicked.current = false;
    replaceQuery({ session: undefined });
  }, [agent]);

  const askDebugger = useCallback(
    async (trace: TraceRecord) => {
      const prompt = [
        `Use the ${DEBUGGER_SUBAGENT} subagent to analyze trace "${trace.sessionId}" ("${trace.title}").`,
        "Walk its spans and tool calls, identify the root cause of any failure, wasted tokens, or context bloat,",
        "name the exact step worth forking, and propose the counterfactual (tool output override, steering message,",
        "or model) most likely to fix it.",
      ].join(" ");
      await agent.send(prompt, activeTurn(agent.view) ? { turnPolicy: "queue" } : undefined);
    },
    [agent],
  );

  const [replayStep, setReplayStep] = useState<number | null>(null);
  const selectedTrace = traces.find((trace) => trace.sessionId === selectedId);
  const outcome = selectedTrace ? runOutcome(selectedTrace.status) : null;
  const agentLamp =
    agent.status === "busy"
      ? { tone: "ok" as const, busy: true, label: "Agent working" }
      : agent.status === "resuming"
        ? { tone: "wait" as const, busy: true, label: "Agent catching up" }
        : { tone: "wait" as const, busy: false, label: "Agent idle" };

  return (
    <div className="min-h-dvh bg-stage">
      <header className="tt-aluminum sticky top-0 z-20 border-b border-hair">
        <div className="mx-auto flex max-w-[1600px] flex-wrap items-center justify-between gap-x-5 gap-y-2.5 px-4 py-3">
          <div className="min-w-0">
            <h1 className="text-[20px] leading-tight font-semibold tracking-tight sm:text-[22px]">
              eve time travel
              {selectedId ? (
                <code className="ml-1.5 font-mono text-[0.78em] font-medium text-ink-muted">{shortId(selectedId)}</code>
              ) : null}
            </h1>
            <p className="mt-0.5 max-w-[62ch] text-[14px] text-ink-muted">
              Scrub a run, fork it at any step, and pin the fix as an eval.
            </p>
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <label htmlFor="tt-session-switcher" className="sr-only">
              Run on the instrument
            </label>
            <select
              id="tt-session-switcher"
              value={selectedId ?? ""}
              onChange={(event) => {
                if (event.target.value) selectTrace(event.target.value);
              }}
              disabled={traces.length === 0}
              className="h-9 max-w-[min(22rem,80vw)] min-w-0 truncate rounded-lg border border-rule bg-sheet px-2.5 font-mono text-[13px] text-ink shadow-[inset_0_1px_0_#fff] disabled:text-ink-muted"
            >
              {traces.length === 0 ? <option value="">{tracesQuery.isFetching ? "Loading runs…" : "No runs yet"}</option> : null}
              {selectedId && !traces.some((trace) => trace.sessionId === selectedId) ? (
                <option value={selectedId}>{shortId(selectedId)}</option>
              ) : null}
              {traces.map((trace) => (
                <option key={trace.sessionId} value={trace.sessionId}>
                  {trace.fork ? `fork at ${trace.fork.branchStepIndex}: ` : ""}
                  {trace.scenarioTag ? `[${trace.scenarioTag}] ` : ""}
                  {trace.title} ({shortId(trace.sessionId)}, {trace.status}, {formatRelative(trace.updatedAt)})
                  {trace.sessionId === liveSessionId ? ", live" : ""}
                  {trace.isSample ? ", sample" : ""}
                </option>
              ))}
            </select>
            <Button
              size="sm"
              variant="secondary"
              aria-label="Refresh runs"
              title={storage === "vercel-blob" ? "Traces stored in Vercel Blob" : storage === "local" ? "Traces stored on the local disk" : undefined}
              loading={tracesQuery.isFetching}
              icon={
                storage === "vercel-blob" ? (
                  <Cloud className="size-3.5" aria-hidden />
                ) : storage === "local" ? (
                  <HardDrive className="size-3.5" aria-hidden />
                ) : (
                  <RefreshCw className="size-3.5" aria-hidden />
                )
              }
              onClick={refreshTraces}
            >
              Refresh
            </Button>
            <div className="flex flex-wrap gap-2" aria-live="polite">
              <Lamp tone={replayStep !== null ? "ok" : agentLamp.tone} busy={replayStep !== null || agentLamp.busy}>
                {replayStep !== null ? `Replaying step ${replayStep}` : agentLamp.label}
              </Lamp>
              {outcome && selectedTrace ? (
                <Lamp
                  tone={outcome.tone}
                  icon={
                    <StationGlyph
                      state={
                        selectedTrace.status === "completed"
                          ? "completed"
                          : selectedTrace.status === "paused"
                            ? "pending"
                            : selectedTrace.status === "running"
                              ? "running"
                              : "incomplete"
                      }
                    />
                  }
                >
                  {outcome.label}
                </Lamp>
              ) : null}
            </div>
          </div>
        </div>
      </header>

      <main className="mx-auto grid max-w-[1600px] grid-cols-1 gap-4 p-4 lg:grid-cols-[minmax(360px,5fr)_8fr]">
        <div className="h-[78vh] min-h-[520px] lg:sticky lg:top-[92px] lg:h-[calc(100dvh-108px)]">
          <AgentPane
            agent={agent}
            onNewSession={startNewSession}
            onInspectTurn={liveSessionId ? () => selectTrace(liveSessionId) : undefined}
            briefing={<TraceBriefing sessionId={selectedId} />}
          />
        </div>
        <div className="min-w-0">
          <Inspector
            tracesCount={traces.length}
            tracesLoading={tracesQuery.isFetching}
            tracesError={tracesError}
            onRefresh={refreshTraces}
            selectedId={selectedId}
            onSelect={selectTrace}
            liveSessionId={liveSessionId}
            onAskDebugger={askDebugger}
            askDisabled={agent.status === "resuming"}
            onReplayChange={setReplayStep}
          />
        </div>
      </main>
    </div>
  );
}
