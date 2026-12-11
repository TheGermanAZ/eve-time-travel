"use client";

import { createAgent, registerTools } from "@ui-sdk/react/agent";
import { activeTurn, activity } from "eve/events";
import { useEveAgent } from "eve/react";
import type { TraceRecord } from "eve-time-travel/contracts";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { errorMessage } from "../_lib/api";
import type { ModelRouteKind } from "../../agent/lib/model-route";
import { DEBUGGER_SUBAGENT } from "../_lib/format";
import { useInvalidateTraces, useTracesQuery } from "../_lib/queries";
import { TraceBriefing } from "./briefing";
import { RunStudio } from "./run-studio";
import { SessionSheet, preloadAgentPane } from "./session-sheet";
import { TracePicker } from "./trace-picker";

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
 * create two). A step on a control marked `data-agent-confirm`, like the fork form's "Live"
 * mode, always waits for the person.
 */
function getUiAgent(): UiAgent {
  uiAgent ??= createAgent({ allow: (step) => !step.confirm });
  return uiAgent;
}

/** Lets a browser agent (WebMCP) read and drive the page's ui-sdk components while it is mounted. */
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

function Mark() {
  return (
    <span className="tt-mark">
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden>
        <path d="M1 5.5h16" stroke="#061b31" strokeWidth="1.5" />
        <path d="M5 5.5c3 0 3.6 7 8 7h4" stroke="#7f7dfc" strokeWidth="1.5" fill="none" />
        <path d="M9 5.5c2.4 0 3 3.2 8 3.2" stroke="#f44bcc" strokeWidth="1.2" fill="none" />
      </svg>
      eve time travel
    </span>
  );
}

export function Workbench({
  initialSessionId,
  initialTraceId,
  initialForkId,
  initialSheetOpen = false,
  modelRoute,
}: {
  readonly initialSessionId?: string;
  readonly initialTraceId?: string;
  readonly initialForkId?: string;
  /** `?sheet=open`: start with the session sheet open, as a live fork's "Answer it" link does. */
  readonly initialSheetOpen?: boolean;
  /** Where live model calls go: AI Gateway, the Anthropic API, or the offline mock. */
  readonly modelRoute: ModelRouteKind;
}) {
  ensureDemoVisitorCookie();
  useUiAgentBridge();
  const tracesQuery = useTracesQuery();
  const invalidateTraces = useInvalidateTraces();
  const traces: readonly TraceRecord[] = tracesQuery.data?.traces ?? EMPTY_TRACES;
  const storage = tracesQuery.data?.storage ?? null;
  const [selectedId, setSelectedId] = useState<string | null>(initialTraceId ?? null);
  const userPicked = useRef(initialTraceId !== undefined);
  const timers = useRef<number[]>([]);
  const [sessionOpen, setSessionOpen] = useState(initialSheetOpen);
  const [sessionMounted, setSessionMounted] = useState(initialSheetOpen);

  // A settled turn rewrites the live trace (and any diff or eval built from it): mark every time-travel query stale.
  const scheduleSettledRefresh = useCallback(() => {
    for (const id of timers.current) window.clearTimeout(id);
    timers.current = SETTLE_REFRESH_DELAYS_MS.map((delay) => window.setTimeout(() => void invalidateTraces(), delay));
  }, [invalidateTraces]);

  useEffect(() => {
    const pending = timers;
    return () => {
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

  // Also refresh when the hook's own status drops back to idle (covers resumed turns).
  const previousStatus = useRef(agent.status);
  useEffect(() => {
    if (previousStatus.current !== "idle" && agent.status === "idle") scheduleSettledRefresh();
    previousStatus.current = agent.status;
  }, [agent.status, scheduleSettledRefresh]);

  const liveSessionId = agent.session?.sessionId;

  // Follow the live session's trace until the user picks one; otherwise fall back to the newest run.
  useEffect(() => {
    if (traces.length === 0) return;
    const liveTrace = liveSessionId ? traces.find((trace) => trace.sessionId === liveSessionId) : undefined;
    if (!userPicked.current && liveTrace && selectedId !== liveTrace.sessionId) {
      setSelectedId(liveTrace.sessionId);
      return;
    }
    if (selectedId === null || !traces.some((trace) => trace.sessionId === selectedId)) {
      if (selectedId !== null && userPicked.current) return; // A fork may not be listed yet; keep it.
      setSelectedId((liveTrace ?? traces.find((trace) => !trace.fork) ?? traces[0])!.sessionId);
    }
  }, [traces, liveSessionId, selectedId]);

  const selectTrace = useCallback((sessionId: string) => {
    userPicked.current = true;
    setSelectedId(sessionId);
    replaceQuery({ trace: sessionId, fork: undefined });
  }, []);

  const openSession = useCallback((open: boolean) => {
    if (open) setSessionMounted(true);
    else replaceQuery({ sheet: undefined });
    setSessionOpen(open);
  }, []);

  const startNewSession = useCallback(() => {
    agent.newSession();
    userPicked.current = false;
    replaceQuery({ session: undefined });
  }, [agent]);

  const [askNote, setAskNote] = useState<string | null>(null);
  const askDebugger = useCallback(
    (trace: TraceRecord) => {
      openSession(true);
      const prompt = [
        `Use the ${DEBUGGER_SUBAGENT} subagent to analyze trace "${trace.sessionId}" ("${trace.title}").`,
        "Walk its spans and tool calls, identify the root cause of any failure, wasted tokens, or context bloat,",
        "name the exact step worth forking, and propose the counterfactual (tool output override, steering message,",
        "or model) most likely to fix it.",
      ].join(" ");
      setAskNote(null);
      agent
        .send(prompt, activeTurn(agent.view) ? { turnPolicy: "queue" } : undefined)
        .catch((error: unknown) => setAskNote(errorMessage(error)));
    },
    [agent, openSession],
  );

  // What the session button says: the agent's state at a glance, never a decoration.
  const current = activity(agent.view);
  const sessionLabel =
    current.kind === "waiting-on-interaction"
      ? "Approval needed"
      : agent.status === "busy"
        ? "Agent working"
        : agent.status === "resuming"
          ? "Catching up"
          : "Live session";
  const sessionBusy = agent.status === "busy" || agent.status === "resuming";
  const selectedTrace = traces.find((trace) => trace.sessionId === selectedId);

  const frame = ({ title, actions, body }: { readonly title: string | null; readonly actions: ReactNode; readonly body: ReactNode }) => (
    <div className="tt-app">
      <div className="tt-rail l" aria-hidden />
      <div className="tt-rail r" aria-hidden />
      <header className="tt-bar">
        <Mark />
        <nav className="tt-crumb" aria-label="Breadcrumb">
          <span>Traces</span>
          <span className="sep" aria-hidden>
            /
          </span>
          <TracePicker
            traces={traces}
            selectedId={selectedTrace?.fork?.parentSessionId ?? selectedId}
            currentTitle={title ?? (tracesQuery.isPending ? "Loading runs…" : "Pick a run")}
            liveSessionId={liveSessionId}
            loading={tracesQuery.isFetching}
            onSelect={selectTrace}
            onRefresh={() => void tracesQuery.refetch()}
          />
        </nav>
        {storage ? (
          <span className="tt-store" title={storage === "local" ? "Traces stored on the local disk" : "Traces stored in Vercel Blob"}>
            Traces on <b>{storage === "local" ? "local disk" : "Vercel Blob"}</b>
          </span>
        ) : null}
        <button
          type="button"
          className="tt-btn quiet"
          aria-haspopup="dialog"
          aria-expanded={sessionOpen}
          onPointerEnter={preloadAgentPane}
          onFocus={preloadAgentPane}
          onClick={() => openSession(!sessionOpen)}
        >
          {sessionBusy || current.kind === "waiting-on-interaction" ? (
            <span className="tt-busy" style={{ font: "inherit", color: "inherit" }}>
              <i aria-hidden />
              {sessionLabel}
            </span>
          ) : (
            sessionLabel
          )}
        </button>
        {actions}
      </header>
      {body}
      {askNote ? (
        <p className="tt-error" role="alert" style={{ padding: "0 var(--pad)" }}>
          The debugger request failed: {askNote}
        </p>
      ) : null}
    </div>
  );

  let page: ReactNode;
  if (selectedId) {
    page = (
      <RunStudio
        key={selectedTrace?.fork?.parentSessionId ?? selectedId}
        selectedId={selectedId}
        initialForkId={initialForkId}
        frame={frame}
        onForkChange={(forkId) => replaceQuery({ fork: forkId })}
        onAskDebugger={askDebugger}
        askLabel="Ask the debugger"
        overlayOpen={sessionOpen}
        modelRoute={modelRoute}
      />
    );
  } else {
    const error = tracesQuery.error ? errorMessage(tracesQuery.error) : null;
    page = frame({
      title: null,
      actions: null,
      body: (
        <section className="tt-run" aria-live="polite">
          {error ? (
            <h1 className="tt-error">
              The runs did not load: {error}
              <button type="button" className="tt-link" onClick={() => void tracesQuery.refetch()}>
                Retry
              </button>
            </h1>
          ) : tracesQuery.isPending ? (
            <h1>
              <span className="tt-soft">Loading runs…</span>
            </h1>
          ) : (
            <>
              <h1>
                No runs yet.{" "}
                <span className="tt-soft">
                  Start the live session and run a scenario; every turn becomes a run you can scrub, fork, diff and pin as an eval.
                </span>
              </h1>
              <div className="tt-run-act">
                <button type="button" className="tt-btn primary" onClick={() => openSession(true)}>
                  Open the live session
                </button>
              </div>
            </>
          )}
        </section>
      ),
    });
  }

  return (
    <>
      {page}
      <SessionSheet
        open={sessionOpen}
        onOpenChange={openSession}
        mounted={sessionMounted}
        agent={agent}
        onNewSession={startNewSession}
        onInspectTurn={
          liveSessionId
            ? () => {
                selectTrace(liveSessionId);
                openSession(false);
              }
            : undefined
        }
        briefing={<TraceBriefing sessionId={selectedId} />}
      />
    </>
  );
}
