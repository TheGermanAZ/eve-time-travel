import { Cause, Effect, Match, Option, Schema, SchemaIssue } from "effect";
import { defineChannel, GET, POST } from "eve/channels";
import { localDev, routeAuth, vercelOidc } from "eve/channels/auth";
import {
  ForkRequestSchema,
  TIME_TRAVEL_ROUTES,
  type ExportEvalResponse,
  type ForkRequest,
  type ForkResponse,
  type TraceDetailResponse,
  type TraceListResponse,
  type TraceRecord,
  type TrajectoryDiff,
} from "../lib/contracts.js";
import { diffTracesEffect } from "../lib/diff.js";
import {
  ForkError,
  TraceNotFoundError,
  type EvalCodegenError,
  type InvalidSessionIdError,
  type TraceStorageError,
} from "../lib/errors.js";
import { generateEvalEffect } from "../lib/eval-codegen.js";
import { buildCounterfactualForkEffect, forkSessionId } from "../lib/fork.js";
import { runTimeTravel, SessionLockService, type TimeTravelServices } from "../lib/runtime.js";
import { TraceStoreService } from "../lib/store.js";
import { previewOf, safeStringify, truncate } from "../lib/trace-builder.js";

const BASE = TIME_TRAVEL_ROUTES.traces;

const decodeForkRequest = Schema.decodeUnknownEffect(ForkRequestSchema);
const formatIssues = SchemaIssue.makeFormatterStandardSchemaV1();

/**
 * Devtools API for the time-travel UI. Reads are open like the rest of the
 * channel; a live fork starts a real agent session, so it requires an
 * authenticated caller (Vercel OIDC, or the local dev server).
 *
 * Each route is an Effect program over `TraceStoreService`; `respond` maps its
 * typed failures to HTTP responses in one place.
 */
export default defineChannel({
  routes: [
    GET(BASE, async () =>
      respond(
        "list",
        Effect.gen(function* () {
          const store = yield* TraceStoreService;
          const traces = yield* store.seedIfEmpty;
          return json<TraceListResponse>({ storage: store.backend, traces });
        }),
      ),
    ),

    GET(`${BASE}/:sessionId`, async (_request, { params }) =>
      respond(
        "detail",
        Effect.gen(function* () {
          const store = yield* TraceStoreService;
          yield* store.seedIfEmpty;
          const trace = yield* store.getTrace(param(params, "sessionId"));
          const forks = yield* store.listForks(trace.sessionId);
          return json<TraceDetailResponse>({ storage: store.backend, trace, forks });
        }),
      ),
    ),

    POST(`${BASE}/:sessionId/fork`, async (request, { from, params }) =>
      respond(
        "fork",
        Effect.gen(function* () {
          const body = yield* Effect.promise(() => request.json().catch(() => undefined));
          const forkRequest: ForkRequest = yield* decodeForkRequest(body);
          const store = yield* TraceStoreService;
          const parent = yield* store.getTrace(param(params, "sessionId"));

          if (!forkRequest.executeLive) {
            const forkedTrace = yield* store.saveTrace(yield* buildCounterfactualForkEffect(parent, forkRequest));
            return json<ForkResponse>({ forkedTrace, mode: "simulated-counterfactual" }, 201);
          }

          const auth = yield* Effect.promise(() => routeAuth(request, [vercelOidc(), localDev()]));
          if (auth instanceof Response) return auth;

          const now = new Date();
          const address = `fork:${forkSessionId(parent.sessionId, forkRequest, now)}`;
          const prompt = parent.userPrompts[0] ?? "Continue the task.";
          const delivery = yield* Effect.tryPromise({
            try: () =>
              from(address).send(forkRequest.promptPrefix ? `${forkRequest.promptPrefix}\n\n${prompt}` : prompt, {
                auth: null,
                context: liveForkContext(parent, forkRequest),
                title: forkRequest.title ?? `Live fork of ${truncate(parent.title, 60)}`,
              }),
            catch: (cause) =>
              new ForkError({
                parentSessionId: parent.sessionId,
                reason: `live session could not start: ${cause instanceof Error ? cause.message : String(cause)}`,
                cause,
              }),
          }).pipe(Effect.withSpan("time-travel.fork.live", { attributes: { parentSessionId: parent.sessionId } }));

          // Persist the lineage now; the capture hook fills in the live session's steps as they run.
          // The live session may already have recorded events (a fast model can finish its whole
          // turn before `send` returns), so merge the lineage into whatever capture saved, under the
          // same per-session lock the capture hook takes, instead of overwriting it.
          const simulated = yield* buildCounterfactualForkEffect(parent, forkRequest, {
            sessionId: delivery.sessionId,
            now,
          });
          const title =
            forkRequest.title ??
            `Live fork of “${truncate(parent.title, 60)}” @ step ${simulated.fork?.branchStepIndex ?? 0}`;
          const locks = yield* SessionLockService;
          const forkedTrace = yield* locks.withSessionLock(
            delivery.sessionId,
            Effect.gen(function* () {
              const captured = Option.getOrNull(yield* store.findTrace(delivery.sessionId));
              return yield* store.saveTrace(
                captured
                  ? { ...captured, title, ...(simulated.fork ? { fork: simulated.fork } : {}) }
                  : {
                      ...simulated,
                      title,
                      status: "running",
                      assistantReplies: [],
                      toolCalls: [],
                      spans: [],
                      tokenSeries: [],
                      events: [],
                      totalTokensIn: 0,
                      totalTokensOut: 0,
                      totalDurationMs: 0,
                      codeModeSavedBytes: 0,
                    },
              );
            }),
          );
          return json<ForkResponse>({ forkedTrace, liveDeliveryId: delivery.deliveryId, mode: "live" }, 202);
        }),
      ),
    ),

    GET(`${BASE}/:sessionId/diff/:forkSessionId`, async (_request, { params }) =>
      respond(
        "diff",
        Effect.gen(function* () {
          const store = yield* TraceStoreService;
          yield* store.seedIfEmpty;
          const [base, fork] = yield* Effect.all(
            [
              store.getTrace(param(params, "sessionId")),
              store
                .getTrace(param(params, "forkSessionId"))
                .pipe(
                  Effect.catchTag("TraceNotFoundError", (e) =>
                    Effect.fail(new TraceNotFoundError({ sessionId: e.sessionId, subject: "fork" })),
                  ),
                ),
            ],
            { concurrency: 2 },
          );
          return json<TrajectoryDiff>(yield* diffTracesEffect(base, fork));
        }),
      ),
    ),

    GET(`${BASE}/:sessionId/export-eval`, async (_request, { params }) =>
      respond(
        "export-eval",
        Effect.gen(function* () {
          const store = yield* TraceStoreService;
          yield* store.seedIfEmpty;
          const trace = yield* store.getTrace(param(params, "sessionId"));
          return json<ExportEvalResponse>(yield* generateEvalEffect(trace));
        }),
      ),
    ),
  ],
});

/** What a live fork's first turn is told about the run it branches from. */
function liveForkContext(parent: TraceRecord, request: ForkRequest): string[] {
  const branch = Math.min(Math.max(0, request.branchStepIndex), parent.toolCalls.length);
  const replayed = parent.toolCalls.slice(0, branch).map((call) => {
    const result = previewOf(call, 400) ?? "(no output)";
    return `- step ${call.stepIndex}: ${call.name}(${truncate(safeStringify(call.input), 200)}) → ${result}`;
  });
  const context = [
    [
      `You are re-running a previous session (${parent.sessionId}) from step ${branch}.`,
      replayed.length > 0
        ? `These tool calls already ran and their results stand; do not repeat them:\n${replayed.join("\n")}`
        : "No earlier tool calls are replayed.",
    ].join("\n"),
  ];
  if (request.overrideToolOutput !== undefined) {
    const tool = request.overrideToolName ?? parent.toolCalls[branch]?.name ?? "the next tool";
    context.push(
      `Use this result for ${tool} instead of calling it again:\n${truncate(safeStringify(request.overrideToolOutput, 2), 20_000)}`,
    );
  }
  if (request.injectedSteering) context.push(`Guidance for this run: ${request.injectedSteering}`);
  // The fork form's model choice. An agent whose model is dynamic can read this line to run the
  // fork on that model; the showcase does in direct-Anthropic mode.
  if (request.modelOverride) context.push(`Model for this run: ${request.modelOverride}`);
  return context;
}

/** Every typed failure a devtools route can produce. */
type RouteError =
  | TraceNotFoundError
  | InvalidSessionIdError
  | TraceStorageError
  | ForkError
  | EvalCodegenError
  | Schema.SchemaError;

/** A missing trace is a 404, an invalid fork body a 400, and any other typed failure a logged 500. */
const failureResponse = (error: RouteError): Response =>
  Match.value(error).pipe(
    Match.tag("TraceNotFoundError", (e) => notFound(e.subject ?? "trace", e.sessionId)),
    Match.tag("InvalidSessionIdError", (e) => notFound("trace", e.sessionId)),
    Match.tag("SchemaError", (e) => json({ error: "invalid_fork_request", issues: formatIssues(e.issue).issues }, 400)),
    Match.orElse((e) => internalError(e)),
  );

/** Runs a route program on the mount's runtime; failures and defects become JSON error responses. */
function respond(route: string, program: Effect.Effect<Response, RouteError, TimeTravelServices>): Promise<Response> {
  return runTimeTravel(
    program.pipe(
      Effect.catch((error) => Effect.sync(() => failureResponse(error))),
      // Defects (thrown exceptions) keep the old contract: logged, then a 500 with the message.
      Effect.catchCause((cause) => Effect.sync(() => internalError(Cause.squash(cause)))),
      Effect.withSpan(`time-travel.devtools.${route}`),
    ),
  );
}

function internalError(error: unknown): Response {
  console.error("[eve-time-travel] devtools route failed", error);
  return json({ error: "internal_error", message: error instanceof Error ? error.message : String(error) }, 500);
}

function json<T>(body: T, status = 200): Response {
  return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

function notFound(what: string, id: string): Response {
  return json({ error: `${what}_not_found`, sessionId: id }, 404);
}

function param(params: Readonly<Record<string, string>>, name: string): string {
  return params[name] ?? "";
}
