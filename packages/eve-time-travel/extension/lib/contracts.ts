import { Schema } from "effect";

// Wire contracts for the time-travel devtools API, stored traces, and tool results.
//
// Each DTO is an Effect `Schema` plus a same-named interface derived from it, so the
// runtime validator and the static type can't drift. Interfaces (rather than bare type
// aliases) keep the names readable in the emitted `.d.ts` that UIs import.
//
// Browser code must only `import type` from "eve-time-travel/contracts": the built
// module carries Node shims. Value imports belong on the server.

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

// ---------------------------------------------------------------------------
// Enumerations
// ---------------------------------------------------------------------------

export const TraceStorageModeSchema = Schema.Literals(["vercel-blob", "local"]);
export type TraceStorageMode = Schema.Schema.Type<typeof TraceStorageModeSchema>;

export const SpanKindSchema = Schema.Literals([
  "session",
  "turn",
  "model",
  "tool",
  "workflow",
  "subagent",
  "code-mode",
  "approval",
]);
export type SpanKind = Schema.Schema.Type<typeof SpanKindSchema>;

export const SpanStatusSchema = Schema.Literals(["running", "completed", "failed", "paused", "cancelled"]);
export type SpanStatus = Schema.Schema.Type<typeof SpanStatusSchema>;

export const StepDiffStatusSchema = Schema.Literals(["identical", "modified", "added", "removed"]);
export type StepDiffStatus = Schema.Schema.Type<typeof StepDiffStatusSchema>;

export const ForkModeSchema = Schema.Literals(["live", "simulated-counterfactual"]);
export type ForkMode = Schema.Schema.Type<typeof ForkModeSchema>;

// Step positions are integers; measured quantities (tokens, bytes, durations) are finite numbers.
const StepIndex = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Metric = Schema.Finite;
const JsonObject = Schema.Record(Schema.String, Schema.Unknown);

// ---------------------------------------------------------------------------
// Trace records
// ---------------------------------------------------------------------------

export const TraceToolCallSchema = Schema.Struct({
  callId: Schema.String,
  turnId: Schema.String,
  stepIndex: StepIndex,
  name: Schema.String,
  input: Schema.Unknown,
  output: Schema.optionalKey(Schema.Unknown),
  error: Schema.optionalKey(Schema.String),
  status: SpanStatusSchema,
  startedAt: Schema.String,
  finishedAt: Schema.optionalKey(Schema.String),
  durationMs: Schema.optionalKey(Metric),
  isCodeMode: Schema.optionalKey(Schema.Boolean),
  isSubagent: Schema.optionalKey(Schema.Boolean),
  bytesInContext: Schema.optionalKey(Metric),
  bytesSavedInVm: Schema.optionalKey(Metric),
});
export interface TraceToolCall extends Schema.Schema.Type<typeof TraceToolCallSchema> {}

export const TraceSpanSchema = Schema.Struct({
  id: Schema.String,
  parentId: Schema.optionalKey(Schema.String),
  turnId: Schema.optionalKey(Schema.String),
  stepIndex: StepIndex,
  kind: SpanKindSchema,
  label: Schema.String,
  status: SpanStatusSchema,
  startedAt: Schema.String,
  finishedAt: Schema.optionalKey(Schema.String),
  durationMs: Schema.optionalKey(Metric),
  model: Schema.optionalKey(Schema.String),
  tokensIn: Schema.optionalKey(Metric),
  tokensOut: Schema.optionalKey(Metric),
  meta: Schema.optionalKey(JsonObject),
});
export interface TraceSpan extends Schema.Schema.Type<typeof TraceSpanSchema> {}

export const TraceTokenPointSchema = Schema.Struct({
  stepIndex: StepIndex,
  label: Schema.String,
  inputTokens: Metric,
  outputTokens: Metric,
  cumulativeTokens: Metric,
});
export interface TraceTokenPoint extends Schema.Schema.Type<typeof TraceTokenPointSchema> {}

export const TraceForkLineageSchema = Schema.Struct({
  parentSessionId: Schema.String,
  branchStepIndex: StepIndex,
  overrideToolName: Schema.optionalKey(Schema.String),
  overrideToolOutput: Schema.optionalKey(Schema.Unknown),
  injectedSteering: Schema.optionalKey(Schema.String),
  modelOverride: Schema.optionalKey(Schema.String),
  promptPrefix: Schema.optionalKey(Schema.String),
  createdAt: Schema.String,
});
export interface TraceForkLineage extends Schema.Schema.Type<typeof TraceForkLineageSchema> {}

export const TraceEventEntrySchema = Schema.Struct({
  line: Metric,
  type: Schema.String,
  timestamp: Schema.String,
  summary: Schema.String,
  payload: Schema.optionalKey(JsonObject),
});
export interface TraceEventEntry extends Schema.Schema.Type<typeof TraceEventEntrySchema> {}

export const TraceRecordSchema = Schema.Struct({
  sessionId: Schema.String,
  title: Schema.String,
  agentName: Schema.String,
  model: Schema.String,
  status: SpanStatusSchema,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  totalTokensIn: Metric,
  totalTokensOut: Metric,
  totalDurationMs: Metric,
  codeModeSavedBytes: Metric,
  isSample: Schema.optionalKey(Schema.Boolean),
  scenarioTag: Schema.optionalKey(Schema.String),
  fork: Schema.optionalKey(TraceForkLineageSchema),
  userPrompts: Schema.Array(Schema.String),
  assistantReplies: Schema.Array(Schema.String),
  toolCalls: Schema.Array(TraceToolCallSchema),
  spans: Schema.Array(TraceSpanSchema),
  tokenSeries: Schema.Array(TraceTokenPointSchema),
  events: Schema.Array(TraceEventEntrySchema),
});
export interface TraceRecord extends Schema.Schema.Type<typeof TraceRecordSchema> {}

/** A stored trace serialized as JSON text (local files and Blob objects). */
export const TraceRecordJsonSchema = Schema.fromJsonString(TraceRecordSchema);

// ---------------------------------------------------------------------------
// Devtools API
// ---------------------------------------------------------------------------

export const TraceListResponseSchema = Schema.Struct({
  storage: TraceStorageModeSchema,
  traces: Schema.Array(TraceRecordSchema),
});
export interface TraceListResponse extends Schema.Schema.Type<typeof TraceListResponseSchema> {}

export const TraceDetailResponseSchema = Schema.Struct({
  storage: TraceStorageModeSchema,
  trace: TraceRecordSchema,
  forks: Schema.Array(TraceRecordSchema),
});
export interface TraceDetailResponse extends Schema.Schema.Type<typeof TraceDetailResponseSchema> {}

/** Body of `POST …/traces/:sessionId/fork`; decoded and checked before any fork runs. */
export const ForkRequestSchema = Schema.Struct({
  branchStepIndex: StepIndex,
  overrideToolName: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
  overrideToolOutput: Schema.optionalKey(Schema.Unknown),
  injectedSteering: Schema.optionalKey(Schema.String),
  modelOverride: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1))),
  promptPrefix: Schema.optionalKey(Schema.String),
  executeLive: Schema.optionalKey(Schema.Boolean),
  title: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200))),
});
export interface ForkRequest extends Schema.Schema.Type<typeof ForkRequestSchema> {}

export const ForkResponseSchema = Schema.Struct({
  forkedTrace: TraceRecordSchema,
  liveDeliveryId: Schema.optionalKey(Schema.String),
  mode: ForkModeSchema,
});
export interface ForkResponse extends Schema.Schema.Type<typeof ForkResponseSchema> {}

export const StepDiffEntrySchema = Schema.Struct({
  stepIndex: StepIndex,
  status: StepDiffStatusSchema,
  baseTool: Schema.optionalKey(Schema.String),
  forkTool: Schema.optionalKey(Schema.String),
  baseOutputPreview: Schema.optionalKey(Schema.String),
  forkOutputPreview: Schema.optionalKey(Schema.String),
  tokenDelta: Metric,
  durationDeltaMs: Metric,
  summary: Schema.String,
});
export interface StepDiffEntry extends Schema.Schema.Type<typeof StepDiffEntrySchema> {}

export const TrajectoryDiffSchema = Schema.Struct({
  baseSessionId: Schema.String,
  forkSessionId: Schema.String,
  firstDivergentStep: Schema.NullOr(StepIndex),
  tokenDelta: Metric,
  durationDeltaMs: Metric,
  outcomeChanged: Schema.Boolean,
  baseStatus: SpanStatusSchema,
  forkStatus: SpanStatusSchema,
  steps: Schema.Array(StepDiffEntrySchema),
  replyDiff: Schema.Struct({
    baseReply: Schema.String,
    forkReply: Schema.String,
  }),
});
export interface TrajectoryDiff extends Schema.Schema.Type<typeof TrajectoryDiffSchema> {}

export const ExportEvalResponseSchema = Schema.Struct({
  sessionId: Schema.String,
  filename: Schema.String,
  code: Schema.String,
  stubCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export interface ExportEvalResponse extends Schema.Schema.Type<typeof ExportEvalResponseSchema> {}
