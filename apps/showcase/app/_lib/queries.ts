"use client";

import { keepPreviousData, useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { track } from "@vercel/analytics";
import { useCallback } from "react";
// Type-only: the built contracts module carries Node shims that must not reach the browser bundle.
import type { ForkRequest, TraceListResponse } from "eve-time-travel/contracts";
import { diffTraces, exportEval, forkTrace, getTraceDetail, listTraces } from "./api";

// Server state for the time-travel API. Every query forwards TanStack's `signal`, so a query that
// is superseded or unmounted interrupts its Effect fiber and cancels the fetch.

export const traceKeys = {
  all: ["time-travel"] as const,
  list: () => [...traceKeys.all, "traces"] as const,
  detail: (sessionId: string) => [...traceKeys.all, "trace", sessionId] as const,
  diff: (baseId: string, forkId: string) => [...traceKeys.all, "diff", baseId, forkId] as const,
  exportEval: (sessionId: string) => [...traceKeys.all, "export-eval", sessionId] as const,
};

/** Real traces first, newest first; bundled samples sink to the bottom. */
function sortTraces(response: TraceListResponse): TraceListResponse {
  const traces = [...response.traces].sort(
    (a, b) => Number(a.isSample ?? false) - Number(b.isSample ?? false) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
  );
  return { ...response, traces };
}

export function useTracesQuery() {
  return useQuery({
    queryKey: traceKeys.list(),
    queryFn: ({ signal }) => listTraces(signal),
    select: sortTraces,
  });
}

export function useTraceDetailQuery(sessionId: string | null) {
  return useQuery({
    queryKey: traceKeys.detail(sessionId ?? ""),
    queryFn: ({ signal }) => getTraceDetail(sessionId!, signal),
    enabled: sessionId !== null,
  });
}

export function useDiffQuery(baseId: string | null, forkId: string | null) {
  return useQuery({
    queryKey: traceKeys.diff(baseId ?? "", forkId ?? ""),
    queryFn: ({ signal }) => diffTraces(baseId!, forkId!, signal),
    enabled: baseId !== null && forkId !== null,
    // Keep showing the last diff while a re-diff after a turn settles is in flight.
    placeholderData: keepPreviousData,
  });
}

/** One diff per fork against `baseId`, sharing cache entries with {@link useDiffQuery}. */
export function useForkDiffQueries(baseId: string | null, forkIds: readonly string[]) {
  return useQueries({
    queries: forkIds.map((forkId) => ({
      queryKey: traceKeys.diff(baseId ?? "", forkId),
      queryFn: ({ signal }: { signal: AbortSignal }) => diffTraces(baseId!, forkId, signal),
      enabled: baseId !== null,
    })),
  });
}

export function useExportEvalQuery(sessionId: string | null) {
  return useQuery({
    queryKey: traceKeys.exportEval(sessionId ?? ""),
    queryFn: ({ signal }) => exportEval(sessionId!, signal),
    enabled: sessionId !== null,
  });
}

export function useForkTraceMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ sessionId, body }: { readonly sessionId: string; readonly body: ForkRequest }) =>
      forkTrace(sessionId, body),
    onSuccess: async (response, { body }) => {
      track("trace_forked", { mode: response.mode, step: body.branchStepIndex });
      // A fork adds a trace and a branch to its parent's detail.
      await queryClient.invalidateQueries({ queryKey: traceKeys.all });
    },
  });
}

/** Marks every time-travel query stale and refetches the ones on screen (after a turn settles). */
export function useInvalidateTraces() {
  const queryClient = useQueryClient();
  return useCallback(() => queryClient.invalidateQueries({ queryKey: traceKeys.all }), [queryClient]);
}
