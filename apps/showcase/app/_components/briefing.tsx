"use client";

import type { TraceRecord } from "eve-time-travel/contracts";
import { useMemo } from "react";
import { errorMessage } from "../_lib/api";
import { shortId } from "../_lib/format";
import { buildTraceReportSpec } from "../_lib/gen-ui";
import { useDiffQuery, useTraceDetailQuery } from "../_lib/queries";
import { GenUiRenderer } from "./gen-ui-renderer";
import { ErrorNote, Spinner } from "./ui";

function newestFork(forks: readonly TraceRecord[]): TraceRecord | undefined {
  return [...forks].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))[0];
}

/**
 * The generative Trace and Diff Briefing: a json-render spec built from the trace on the
 * instrument and, when it has one, the diff against its fork (or its parent, for a fork).
 * Shares the inspector's TanStack Query cache entries, so nothing is fetched twice.
 */
export function TraceBriefing({ sessionId }: { readonly sessionId: string | null }) {
  const detailQuery = useTraceDetailQuery(sessionId);
  const detail = detailQuery.data && detailQuery.data.trace.sessionId === sessionId ? detailQuery.data : null;
  const trace = detail?.trace ?? null;
  const pair = useMemo(() => {
    if (!trace || !detail) return null;
    if (trace.fork) return { base: trace.fork.parentSessionId, fork: trace.sessionId };
    const fork = newestFork(detail.forks);
    return fork ? { base: trace.sessionId, fork: fork.sessionId } : null;
  }, [trace, detail]);
  const diffQuery = useDiffQuery(pair?.base ?? null, pair?.fork ?? null);
  const diff =
    diffQuery.data && pair && diffQuery.data.baseSessionId === pair.base && diffQuery.data.forkSessionId === pair.fork
      ? diffQuery.data
      : null;
  const spec = useMemo(() => (trace ? buildTraceReportSpec(trace, diff) : null), [trace, diff]);

  if (!sessionId) {
    return <p className="text-[13.5px] text-ink-muted">Pick a run on the instrument to brief it here.</p>;
  }
  if (detailQuery.error && !trace) {
    return <ErrorNote message={errorMessage(detailQuery.error)} onRetry={() => void detailQuery.refetch()} />;
  }
  if (!spec || !trace) {
    return (
      <div className="flex items-center justify-center gap-2 py-12 font-mono text-[13px] text-ink-muted">
        <Spinner /> Building the briefing…
      </div>
    );
  }
  return (
    <div className="space-y-3">
      <div>
        <h3 className="text-[15px] font-semibold">{trace.title}</h3>
        <p className="mt-0.5 font-mono text-[12.5px] text-ink-muted">
          {shortId(trace.sessionId)}
          {pair ? `, diffed with ${shortId(pair.fork === trace.sessionId ? pair.base : pair.fork)}` : ", no fork to diff yet"}
          {diffQuery.isFetching ? " (updating)" : ""}
        </p>
      </div>
      <GenUiRenderer spec={spec} />
    </div>
  );
}
