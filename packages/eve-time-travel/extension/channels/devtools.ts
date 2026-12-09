import { defineChannel, GET, POST } from "eve/channels";
import { localDev, routeAuth, vercelOidc } from "eve/channels/auth";
import { z } from "zod";
import {
  TIME_TRAVEL_ROUTES,
  type ExportEvalResponse,
  type ForkRequest,
  type ForkResponse,
  type TraceDetailResponse,
  type TraceListResponse,
  type TraceRecord,
  type TrajectoryDiff,
} from "../lib/contracts.js";
import { diffTraces } from "../lib/diff.js";
import { generateEvalFromTrace } from "../lib/eval-codegen.js";
import { buildCounterfactualFork, forkSessionId } from "../lib/fork.js";
import { getTraceStore } from "../lib/runtime.js";
import { previewOf, safeStringify, truncate } from "../lib/trace-builder.js";

const BASE = TIME_TRAVEL_ROUTES.traces;

const forkRequestSchema = z.object({
  branchStepIndex: z.number().int().min(0),
  overrideToolName: z.string().min(1).optional(),
  overrideToolOutput: z.unknown().optional(),
  injectedSteering: z.string().optional(),
  modelOverride: z.string().min(1).optional(),
  promptPrefix: z.string().optional(),
  executeLive: z.boolean().optional(),
  title: z.string().min(1).max(200).optional(),
});

/**
 * Devtools API for the time-travel UI. Reads are open like the rest of the
 * channel; a live fork starts a real agent session, so it requires an
 * authenticated caller (Vercel OIDC, or the local dev server).
 */
export default defineChannel({
  routes: [
    GET(BASE, async () =>
      handle(async () => {
        const store = getTraceStore();
        const traces = await store.seedIfEmpty();
        return json<TraceListResponse>({ storage: store.backend(), traces });
      }),
    ),

    GET(`${BASE}/:sessionId`, async (_request, { params }) =>
      handle(async () => {
        const store = getTraceStore();
        await store.seedIfEmpty();
        const trace = await store.getTrace(param(params, "sessionId"));
        if (!trace) return notFound("trace", param(params, "sessionId"));
        const forks = await store.listForks(trace.sessionId);
        return json<TraceDetailResponse>({ storage: store.backend(), trace, forks });
      }),
    ),

    POST(`${BASE}/:sessionId/fork`, async (request, { from, params }) =>
      handle(async () => {
        const parsed = forkRequestSchema.safeParse(await request.json().catch(() => undefined));
        if (!parsed.success) {
          return json({ error: "invalid_fork_request", issues: parsed.error.issues }, 400);
        }
        const forkRequest = parsed.data as ForkRequest;
        const store = getTraceStore();
        const parent = await store.getTrace(param(params, "sessionId"));
        if (!parent) return notFound("trace", param(params, "sessionId"));

        if (!forkRequest.executeLive) {
          const forkedTrace = await store.saveTrace(buildCounterfactualFork(parent, forkRequest));
          return json<ForkResponse>({ forkedTrace, mode: "simulated-counterfactual" }, 201);
        }

        const auth = await routeAuth(request, [vercelOidc(), localDev()]);
        if (auth instanceof Response) return auth;

        const now = new Date();
        const address = `fork:${forkSessionId(parent.sessionId, forkRequest, now)}`;
        const prompt = parent.userPrompts[0] ?? "Continue the task.";
        const delivery = await from(address).send(
          forkRequest.promptPrefix ? `${forkRequest.promptPrefix}\n\n${prompt}` : prompt,
          {
            auth: null,
            context: liveForkContext(parent, forkRequest),
            title: forkRequest.title ?? `Live fork of ${truncate(parent.title, 60)}`,
          },
        );
        // Persist the lineage now; the capture hook fills in the live session's steps as they run.
        const simulated = buildCounterfactualFork(parent, forkRequest, { sessionId: delivery.sessionId, now });
        const forkedTrace = await store.saveTrace({
          ...simulated,
          title: forkRequest.title ?? `Live fork of “${truncate(parent.title, 60)}” @ step ${simulated.fork?.branchStepIndex ?? 0}`,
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
        });
        return json<ForkResponse>({ forkedTrace, liveDeliveryId: delivery.deliveryId, mode: "live" }, 202);
      }),
    ),

    GET(`${BASE}/:sessionId/diff/:forkSessionId`, async (_request, { params }) =>
      handle(async () => {
        const store = getTraceStore();
        await store.seedIfEmpty();
        const [base, fork] = await Promise.all([
          store.getTrace(param(params, "sessionId")),
          store.getTrace(param(params, "forkSessionId")),
        ]);
        if (!base) return notFound("trace", param(params, "sessionId"));
        if (!fork) return notFound("fork", param(params, "forkSessionId"));
        return json<TrajectoryDiff>(diffTraces(base, fork));
      }),
    ),

    GET(`${BASE}/:sessionId/export-eval`, async (_request, { params }) =>
      handle(async () => {
        const store = getTraceStore();
        await store.seedIfEmpty();
        const trace = await store.getTrace(param(params, "sessionId"));
        if (!trace) return notFound("trace", param(params, "sessionId"));
        return json<ExportEvalResponse>(generateEvalFromTrace(trace));
      }),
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
  return context;
}

async function handle(work: () => Promise<Response>): Promise<Response> {
  try {
    return await work();
  } catch (error) {
    console.error("[eve-time-travel] devtools route failed", error);
    return json({ error: "internal_error", message: error instanceof Error ? error.message : String(error) }, 500);
  }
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
