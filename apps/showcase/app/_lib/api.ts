import type {
  ExportEvalResponse,
  ForkRequest,
  ForkResponse,
  TraceDetailResponse,
  TraceListResponse,
  TrajectoryDiff,
} from "eve-time-travel/contracts";

const TIME_TRAVEL_ROUTES = {
  traces: "/eve/v1/time-travel/traces",
  traceDetail: (sessionId: string) =>
    `/eve/v1/time-travel/traces/${encodeURIComponent(sessionId)}`,
  fork: (sessionId: string) =>
    `/eve/v1/time-travel/traces/${encodeURIComponent(sessionId)}/fork`,
  diff: (sessionId: string, forkSessionId: string) =>
    `/eve/v1/time-travel/traces/${encodeURIComponent(sessionId)}/diff/${encodeURIComponent(forkSessionId)}`,
  exportEval: (sessionId: string) =>
    `/eve/v1/time-travel/traces/${encodeURIComponent(sessionId)}/export-eval`,
} as const;

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    cache: "no-store",
    credentials: "same-origin",
    ...init,
    headers: {
      accept: "application/json",
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...init?.headers,
    },
  });
  if (!response.ok) {
    let detail = response.statusText;
    try {
      const body = (await response.json()) as { error?: string; message?: string };
      detail = body.error ?? body.message ?? detail;
    } catch {
      // Body wasn't JSON; keep the status text.
    }
    throw new ApiError(response.status, `${response.status} ${detail}`.trim());
  }
  return (await response.json()) as T;
}

export function listTraces(signal?: AbortSignal): Promise<TraceListResponse> {
  return request<TraceListResponse>(TIME_TRAVEL_ROUTES.traces, { signal });
}

export function getTraceDetail(sessionId: string, signal?: AbortSignal): Promise<TraceDetailResponse> {
  return request<TraceDetailResponse>(TIME_TRAVEL_ROUTES.traceDetail(sessionId), { signal });
}

export function forkTrace(sessionId: string, body: ForkRequest): Promise<ForkResponse> {
  return request<ForkResponse>(TIME_TRAVEL_ROUTES.fork(sessionId), {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function diffTraces(
  baseSessionId: string,
  forkSessionId: string,
  signal?: AbortSignal,
): Promise<TrajectoryDiff> {
  return request<TrajectoryDiff>(TIME_TRAVEL_ROUTES.diff(baseSessionId, forkSessionId), { signal });
}

export function exportEval(sessionId: string, signal?: AbortSignal): Promise<ExportEvalResponse> {
  return request<ExportEvalResponse>(TIME_TRAVEL_ROUTES.exportEval(sessionId), { signal });
}

export function errorMessage(error: unknown): string {
  if (error instanceof DOMException && error.name === "AbortError") return "Request cancelled";
  if (error instanceof Error) return error.message;
  return String(error);
}
