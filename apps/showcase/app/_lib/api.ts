import { Data, Effect, Layer, ManagedRuntime, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest, type HttpClientResponse } from "effect/http";
// Type-only: the built contracts module carries Node shims that must not reach the browser bundle.
import type {
  ExportEvalResponse,
  ForkRequest,
  ForkResponse,
  TraceDetailResponse,
  TraceListResponse,
  TrajectoryDiff,
} from "eve-time-travel/contracts";

// Browser client for the time-travel devtools API, built on Effect's fetch-backed HttpClient.
// Requests run on a small ManagedRuntime; the exported functions stay Promise-based so React
// components keep their AbortController-driven loading flow.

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

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** The API answered with a non-2xx status. */
export class ApiError extends Data.TaggedError("ApiError")<{
  readonly status: number;
  readonly message: string;
}> {}

/** The API answered 2xx, but the body isn't the shape this UI expects. */
export class ApiDecodeError extends Data.TaggedError("ApiDecodeError")<{
  readonly url: string;
  readonly message: string;
}> {}

/** The request never got a response (offline, DNS, CORS, server down). */
export class ApiTransportError extends Data.TaggedError("ApiTransportError")<{
  readonly url: string;
  readonly message: string;
}> {}

// ---------------------------------------------------------------------------
// Browser-local response schemas
// ---------------------------------------------------------------------------
//
// These check the envelope fields the UI branches on, not every trace field. Effect 4
// decoding strips unknown keys, so a decode only *validates*; callers get the original JSON
// back. `checkedAs<T>()` fails to compile if a contract type stops satisfying its schema.

const SpanStatus = Schema.Literals(["running", "completed", "failed", "paused", "cancelled"]);
const StorageMode = Schema.Literals(["vercel-blob", "local"]);

const TraceShape = Schema.Struct({
  sessionId: Schema.String,
  title: Schema.String,
  status: SpanStatus,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  userPrompts: Schema.Array(Schema.String),
  assistantReplies: Schema.Array(Schema.String),
  toolCalls: Schema.Array(Schema.Struct({ stepIndex: Schema.Finite, name: Schema.String, status: SpanStatus })),
  spans: Schema.Array(Schema.Unknown),
  tokenSeries: Schema.Array(Schema.Unknown),
  events: Schema.Array(Schema.Unknown),
});

const TraceListShape = Schema.Struct({ storage: StorageMode, traces: Schema.Array(TraceShape) });
const TraceDetailShape = Schema.Struct({ storage: StorageMode, trace: TraceShape, forks: Schema.Array(TraceShape) });
const ForkShape = Schema.Struct({
  forkedTrace: TraceShape,
  mode: Schema.Literals(["live", "simulated-counterfactual"]),
  liveDeliveryId: Schema.optionalKey(Schema.String),
});
const DiffShape = Schema.Struct({
  baseSessionId: Schema.String,
  forkSessionId: Schema.String,
  firstDivergentStep: Schema.NullOr(Schema.Finite),
  outcomeChanged: Schema.Boolean,
  steps: Schema.Array(
    Schema.Struct({
      stepIndex: Schema.Finite,
      status: Schema.Literals(["identical", "modified", "added", "removed"]),
      summary: Schema.String,
    }),
  ),
  replyDiff: Schema.Struct({ baseReply: Schema.String, forkReply: Schema.String }),
});
const ExportEvalShape = Schema.Struct({
  sessionId: Schema.String,
  filename: Schema.String,
  code: Schema.String,
  stubCount: Schema.Finite,
});

type AnySchema = Schema.Codec<any, any, never, never>;

/** Validates JSON against `schema` and returns it typed as the full contract `T`. */
const checkedAs =
  <T>() =>
  <S extends AnySchema>(schema: [T] extends [S["Type"]] ? S : never) =>
  (url: string, json: unknown): Effect.Effect<T, ApiDecodeError> =>
    Schema.decodeUnknownEffect(schema as S)(json).pipe(
      Effect.as(json as T),
      Effect.mapError((error) => new ApiDecodeError({ url, message: `Unexpected response: ${error.message}` })),
    );

const decodeTraceList = checkedAs<TraceListResponse>()(TraceListShape);
const decodeTraceDetail = checkedAs<TraceDetailResponse>()(TraceDetailShape);
const decodeFork = checkedAs<ForkResponse>()(ForkShape);
const decodeDiff = checkedAs<TrajectoryDiff>()(DiffShape);
const decodeExportEval = checkedAs<ExportEvalResponse>()(ExportEvalShape);

/** What a failed request's JSON body may carry. */
const ErrorBody = Schema.Struct({
  error: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
});

// ---------------------------------------------------------------------------
// Client
// ---------------------------------------------------------------------------

const ClientLive = FetchHttpClient.layer.pipe(
  Layer.provide(Layer.succeed(FetchHttpClient.RequestInit, { cache: "no-store", credentials: "same-origin" })),
);

const runtime = ManagedRuntime.make(ClientLive);

type ApiFailure = ApiError | ApiDecodeError | ApiTransportError;

/** Turns a non-2xx response into an `ApiError` carrying the body's `error`/`message` when present. */
const failWithStatus = (response: HttpClientResponse.HttpClientResponse) =>
  response.json.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(ErrorBody)),
    Effect.map((body) => body.error ?? body.message),
    Effect.orElseSucceed(() => undefined),
    Effect.flatMap((detail) =>
      Effect.fail(new ApiError({ status: response.status, message: `${response.status} ${detail ?? "Request failed"}`.trim() })),
    ),
  );

function call<T>(
  request: HttpClientRequest.HttpClientRequest,
  decode: (url: string, json: unknown) => Effect.Effect<T, ApiDecodeError>,
): Effect.Effect<T, ApiFailure, HttpClient.HttpClient> {
  return Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const response = yield* client
      .execute(HttpClientRequest.acceptJson(request))
      .pipe(Effect.mapError((error) => new ApiTransportError({ url: request.url, message: error.message })));
    if (response.status < 200 || response.status >= 300) return yield* failWithStatus(response);
    const json = yield* response.json.pipe(
      Effect.mapError(() => new ApiDecodeError({ url: request.url, message: "Response was not JSON" })),
    );
    return yield* decode(request.url, json);
  }).pipe(
    // Same-origin calls don't need trace headers; leaving them off keeps requests identical to plain fetch.
    Effect.provideService(HttpClient.TracerPropagationEnabled, false),
    Effect.withSpan("showcase.api", { attributes: { url: request.url, method: request.method } }),
  );
}

/**
 * Runs a request. Aborting `signal` interrupts the fiber, which cancels the fetch; the
 * promise then rejects with an `AbortError`, which {@link errorMessage} reports as cancelled.
 */
async function run<T>(effect: Effect.Effect<T, ApiFailure, HttpClient.HttpClient>, signal?: AbortSignal): Promise<T> {
  try {
    return await runtime.runPromise(effect, signal ? { signal } : undefined);
  } catch (error) {
    if (signal?.aborted) throw new DOMException("The request was aborted.", "AbortError");
    throw error;
  }
}

export function listTraces(signal?: AbortSignal): Promise<TraceListResponse> {
  return run(call(HttpClientRequest.get(TIME_TRAVEL_ROUTES.traces), decodeTraceList), signal);
}

export function getTraceDetail(sessionId: string, signal?: AbortSignal): Promise<TraceDetailResponse> {
  return run(call(HttpClientRequest.get(TIME_TRAVEL_ROUTES.traceDetail(sessionId)), decodeTraceDetail), signal);
}

export function forkTrace(sessionId: string, body: ForkRequest): Promise<ForkResponse> {
  return run(
    call(HttpClientRequest.post(TIME_TRAVEL_ROUTES.fork(sessionId)).pipe(HttpClientRequest.bodyJsonUnsafe(body)), decodeFork),
  );
}

export function diffTraces(
  baseSessionId: string,
  forkSessionId: string,
  signal?: AbortSignal,
): Promise<TrajectoryDiff> {
  return run(call(HttpClientRequest.get(TIME_TRAVEL_ROUTES.diff(baseSessionId, forkSessionId)), decodeDiff), signal);
}

export function exportEval(sessionId: string, signal?: AbortSignal): Promise<ExportEvalResponse> {
  return run(call(HttpClientRequest.get(TIME_TRAVEL_ROUTES.exportEval(sessionId)), decodeExportEval), signal);
}

export function errorMessage(error: unknown): string {
  if (error instanceof DOMException && error.name === "AbortError") return "Request cancelled";
  if (error instanceof Error) return error.message;
  return String(error);
}
