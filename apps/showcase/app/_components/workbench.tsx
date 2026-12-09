"use client";

import { activeTurn } from "eve/events";
import { useEveAgent } from "eve/react";
import { createAgent, registerTools } from "@ui-sdk/react/agent";
import type { TraceRecord } from "eve-time-travel/contracts";
import { Cpu } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "../_lib/api";
import { DEBUGGER_SUBAGENT } from "../_lib/format";
import { useInvalidateTraces, useTracesQuery } from "../_lib/queries";
import { AgentPane } from "./agent-pane";
import { Inspector } from "./inspector";
import { Badge } from "./ui";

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

  return (
    <div className="flex h-dvh min-h-0 flex-col">
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-hairline bg-canvas px-4">
        <div className="flex items-center gap-2.5">
          <svg viewBox="0 0 24 24" className="size-4 fill-ink" aria-hidden>
            <path d="M12 2 22 20H2z" />
          </svg>
          <span className="text-ink-faint">/</span>
          <span className="text-sm font-semibold tracking-tight">eve-time-travel</span>
          <Badge>devtools</Badge>
        </div>
        <div className="flex items-center gap-3 font-mono text-[11px] text-ink-faint">
          <span className="hidden items-center gap-1.5 sm:flex">
            <Cpu className="size-3.5" /> AI Gateway · Workflow · Blob · Code Mode
          </span>
          <span className="flex items-center gap-1.5">
            <span
              className={
                agent.status === "busy"
                  ? "size-1.5 animate-pulse rounded-full bg-sky-400"
                  : agent.status === "resuming"
                    ? "size-1.5 animate-pulse rounded-full bg-amber-400"
                    : "size-1.5 rounded-full bg-emerald-400"
              }
            />
            agent {agent.status}
          </span>
        </div>
      </header>

      <main className="grid min-h-0 flex-1 grid-cols-1 lg:grid-cols-[minmax(360px,5fr)_7fr]">
        <div className="min-h-[70vh] border-b border-hairline lg:min-h-0 lg:border-r lg:border-b-0">
          <AgentPane
            agent={agent}
            onNewSession={startNewSession}
            onInspectTurn={liveSessionId ? () => selectTrace(liveSessionId) : undefined}
          />
        </div>
        <div className="min-h-[80vh] lg:min-h-0">
          <Inspector
            traces={traces}
            storage={storage}
            loading={tracesQuery.isFetching}
            error={tracesError}
            onRefresh={refreshTraces}
            selectedId={selectedId}
            onSelect={selectTrace}
            liveSessionId={liveSessionId}
            onAskDebugger={askDebugger}
            askDisabled={agent.status === "resuming"}
          />
        </div>
      </main>
    </div>
  );
}
