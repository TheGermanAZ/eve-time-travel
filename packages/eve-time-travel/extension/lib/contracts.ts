export const TIME_TRAVEL_ROUTES = {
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

export type TraceStorageMode = "vercel-blob" | "local";

export type SpanKind =
  | "session"
  | "turn"
  | "model"
  | "tool"
  | "workflow"
  | "subagent"
  | "code-mode"
  | "approval";

export type SpanStatus = "running" | "completed" | "failed" | "paused" | "cancelled";

export interface TraceToolCall {
  readonly callId: string;
  readonly turnId: string;
  readonly stepIndex: number;
  readonly name: string;
  readonly input: unknown;
  readonly output?: unknown;
  readonly error?: string;
  readonly status: SpanStatus;
  readonly startedAt: string;
  readonly finishedAt?: string;
  readonly durationMs?: number;
  readonly isCodeMode?: boolean;
  readonly isSubagent?: boolean;
  readonly bytesInContext?: number;
  readonly bytesSavedInVm?: number;
}

export interface TraceSpan {
  readonly id: string;
  readonly parentId?: string;
  readonly turnId?: string;
  readonly stepIndex: number;
  readonly kind: SpanKind;
  readonly label: string;
  readonly status: SpanStatus;
  readonly startedAt: string;
  readonly finishedAt?: string;
  readonly durationMs?: number;
  readonly model?: string;
  readonly tokensIn?: number;
  readonly tokensOut?: number;
  readonly meta?: Record<string, unknown>;
}

export interface TraceTokenPoint {
  readonly stepIndex: number;
  readonly label: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cumulativeTokens: number;
}

export interface TraceForkLineage {
  readonly parentSessionId: string;
  readonly branchStepIndex: number;
  readonly overrideToolName?: string;
  readonly overrideToolOutput?: unknown;
  readonly injectedSteering?: string;
  readonly modelOverride?: string;
  readonly promptPrefix?: string;
  readonly createdAt: string;
}

export interface TraceEventEntry {
  readonly line: number;
  readonly type: string;
  readonly timestamp: string;
  readonly summary: string;
  readonly payload?: Record<string, unknown>;
}

export interface TraceRecord {
  readonly sessionId: string;
  readonly title: string;
  readonly agentName: string;
  readonly model: string;
  readonly status: SpanStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly totalTokensIn: number;
  readonly totalTokensOut: number;
  readonly totalDurationMs: number;
  readonly codeModeSavedBytes: number;
  readonly isSample?: boolean;
  readonly scenarioTag?: string;
  readonly fork?: TraceForkLineage;
  readonly userPrompts: readonly string[];
  readonly assistantReplies: readonly string[];
  readonly toolCalls: readonly TraceToolCall[];
  readonly spans: readonly TraceSpan[];
  readonly tokenSeries: readonly TraceTokenPoint[];
  readonly events: readonly TraceEventEntry[];
}

export interface TraceListResponse {
  readonly storage: TraceStorageMode;
  readonly traces: readonly TraceRecord[];
}

export interface TraceDetailResponse {
  readonly storage: TraceStorageMode;
  readonly trace: TraceRecord;
  readonly forks: readonly TraceRecord[];
}

export interface ForkRequest {
  readonly branchStepIndex: number;
  readonly overrideToolName?: string;
  readonly overrideToolOutput?: unknown;
  readonly injectedSteering?: string;
  readonly modelOverride?: string;
  readonly promptPrefix?: string;
  readonly executeLive?: boolean;
  readonly title?: string;
}

export interface ForkResponse {
  readonly forkedTrace: TraceRecord;
  readonly liveDeliveryId?: string;
  readonly mode: "live" | "simulated-counterfactual";
}

export interface StepDiffEntry {
  readonly stepIndex: number;
  readonly status: "identical" | "modified" | "added" | "removed";
  readonly baseTool?: string;
  readonly forkTool?: string;
  readonly baseOutputPreview?: string;
  readonly forkOutputPreview?: string;
  readonly tokenDelta: number;
  readonly durationDeltaMs: number;
  readonly summary: string;
}

export interface TrajectoryDiff {
  readonly baseSessionId: string;
  readonly forkSessionId: string;
  readonly firstDivergentStep: number | null;
  readonly tokenDelta: number;
  readonly durationDeltaMs: number;
  readonly outcomeChanged: boolean;
  readonly baseStatus: SpanStatus;
  readonly forkStatus: SpanStatus;
  readonly steps: readonly StepDiffEntry[];
  readonly replyDiff: {
    readonly baseReply: string;
    readonly forkReply: string;
  };
}

export interface ExportEvalResponse {
  readonly sessionId: string;
  readonly filename: string;
  readonly code: string;
  readonly stubCount: number;
}
