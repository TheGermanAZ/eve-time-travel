"use client";

import { Popover, PopoverClose, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/react/popover";
import type { TraceRecord } from "eve-time-travel/contracts";
import { formatRelative, shortId } from "../_lib/format";

/** The crumb's run title opens this list of every stored run, newest real runs first. */
export function TracePicker({
  traces,
  selectedId,
  currentTitle,
  liveSessionId,
  loading,
  onSelect,
  onRefresh,
}: {
  readonly traces: readonly TraceRecord[];
  readonly selectedId: string | null;
  readonly currentTitle: string;
  readonly liveSessionId: string | undefined;
  readonly loading: boolean;
  readonly onSelect: (sessionId: string) => void;
  readonly onRefresh: () => void;
}) {
  // Forks live on their parent's timeline; the list shows runs.
  const runs = traces.filter((trace) => !trace.fork);
  return (
    <Popover>
      <PopoverTrigger className="tt-crumb-btn" aria-label={`Run: ${currentTitle}. Switch run`}>
        <span>{currentTitle}</span>
        <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
          <path d="M2 3.5 5 6.5 8 3.5" stroke="currentColor" strokeWidth="1.3" fill="none" />
        </svg>
      </PopoverTrigger>
      <PopoverContent className="tt-pop tt-picker" side="bottom" align="start" sideOffset={10} collisionPadding={16}>
        <PopoverTitle className="tt-sr">Runs</PopoverTitle>
        <ul>
          {runs.map((trace) => {
            const forks = traces.filter((item) => item.fork?.parentSessionId === trace.sessionId).length;
            return (
              <li key={trace.sessionId}>
                <PopoverClose
                  className="tt-picker-item"
                  aria-current={trace.sessionId === selectedId}
                  onClick={() => onSelect(trace.sessionId)}
                >
                  <span className="t">{trace.title}</span>
                  <span className="k">
                    {shortId(trace.sessionId)} · <span className={trace.status === "completed" ? "tt-ok" : trace.status === "failed" ? "tt-fail" : undefined}>{trace.status}</span>
                    {forks > 0 ? ` · ${forks} fork${forks === 1 ? "" : "s"}` : ""}
                    {trace.sessionId === liveSessionId ? " · live session" : ""}
                    {trace.isSample ? " · sample" : ""}
                  </span>
                  <span className="w">{formatRelative(trace.updatedAt)}</span>
                </PopoverClose>
              </li>
            );
          })}
          {runs.length === 0 ? <li className="tt-mute" style={{ padding: "8px 10px" }}>No runs stored yet.</li> : null}
        </ul>
        <div className="foot">
          <span>
            {runs.length} run{runs.length === 1 ? "" : "s"}
          </span>
          {loading ? (
            <span className="tt-busy">
              <i aria-hidden />
              Refreshing…
            </span>
          ) : (
            <button type="button" className="tt-link" style={{ fontSize: 13 }} onClick={onRefresh}>
              Refresh
            </button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
