import { createHash } from "node:crypto";
import { Effect } from "effect";
import type { ForkRequest, TraceForkLineage, TraceRecord, TraceToolCall } from "./contracts.js";
import { ForkError } from "./errors.js";
import { buildTrace, jsonBytes, previewOf, stepFromCall, truncate, type StepInput } from "./trace-builder.js";

export interface CounterfactualOptions {
  /** Session id for the fork. Derived from the parent, request, and time when omitted. */
  readonly sessionId?: string;
  readonly now?: Date;
  /** Final assistant reply to record instead of the synthesized one. */
  readonly reply?: string;
  readonly isSample?: boolean;
}

const CONTEXT_ERROR = /context[_ ]?(length|window)|too many tokens|token limit|maximum context|prompt is too long/i;

/**
 * Builds a deterministic counterfactual fork of `parent` without calling a model.
 *
 * Steps before `branchStepIndex` replay unchanged, with their observed tokens.
 * At the branch the tool output is patched (when `overrideToolOutput` is given),
 * and later steps are re-derived with a small set of explicit rules:
 *
 * 1. Later calls to the patched tool are dropped: the patched result already
 *    gave the agent what it went back for (retry loops, pagination).
 * 2. Later failures caused by context overflow complete when the fork put
 *    under 75% of the parent's bytes into context by that step, or when a
 *    model override was requested.
 * 3. With steering, consecutive identical failed retries collapse to one.
 *
 * Every post-branch step is marked `simulated` and its tokens are re-estimated
 * from what the fork actually put into context.
 */
export function buildCounterfactualFork(
  parent: TraceRecord,
  request: ForkRequest,
  options: CounterfactualOptions = {},
): TraceRecord {
  const now = options.now ?? new Date();
  const branch = clamp(Math.trunc(request.branchStepIndex), 0, parent.toolCalls.length);
  const tokensAt = (stepIndex: number) => parent.tokenSeries.find((p) => p.stepIndex === stepIndex);
  const rebased = (call: TraceToolCall): StepInput => {
    const { startedAt: _startedAt, ...rest } = stepFromCall(call, tokensAt(call.stepIndex));
    return rest;
  };
  const estimated = (call: TraceToolCall): StepInput => {
    const { startedAt: _s, tokensIn: _i, tokensOut: _o, ...rest } = stepFromCall(call);
    return { ...rest, simulated: true };
  };

  const steps: StepInput[] = parent.toolCalls.slice(0, branch).map(rebased);
  const rest = parent.toolCalls.slice(branch);
  const hasOverride = request.overrideToolOutput !== undefined;

  let patchedName: string | undefined;
  let remaining = rest;
  const bytesOf = (s: Pick<StepInput, "bytesInContext" | "output" | "error">) =>
    s.bytesInContext ?? jsonBytes(s.error ?? s.output);
  const forkBytes = () => steps.reduce((sum, s) => sum + bytesOf(s), 0);
  const parentBytesBefore = (stepIndex: number) =>
    parent.toolCalls.filter((c) => c.stepIndex < stepIndex).reduce((sum, c) => sum + bytesOf(c), 0);

  if (hasOverride) {
    const original = rest[0];
    patchedName = request.overrideToolName ?? original?.name ?? "patched_tool";
    const patchedBytes = jsonBytes(request.overrideToolOutput);
    const base = original ? rebased(original) : undefined;
    steps.push({
      ...(base?.callId ? { callId: `${base.callId}_fork` } : {}),
      ...(base?.turnId ? { turnId: base.turnId } : {}),
      // The model run that requested the call saw the same context, so it keeps its tokens.
      ...(base?.tokensIn !== undefined ? { tokensIn: base.tokensIn, tokensOut: base.tokensOut } : {}),
      name: patchedName,
      input: original?.input ?? {},
      output: request.overrideToolOutput,
      status: "completed",
      durationMs: 12,
      bytesInContext: patchedBytes,
      simulated: true,
    });
    remaining = rest.slice(1);
  }

  for (const call of remaining) {
    if (patchedName !== undefined && call.name === patchedName) continue;

    // Context is relieved when the fork put meaningfully less into context than the parent had by this step.
    const contextRelieved = forkBytes() < parentBytesBefore(call.stepIndex) * 0.75;
    if (call.status === "failed" && CONTEXT_ERROR.test(call.error ?? "") && (contextRelieved || request.modelOverride)) {
      const { error: _e, ...ok } = estimated(call);
      steps.push({
        ...ok,
        status: "completed",
        output: {
          simulated: true,
          note: request.modelOverride
            ? `Counterfactual: ${request.modelOverride} has room for this context.`
            : "Counterfactual: context pressure relieved by the patched tool output.",
        },
        bytesInContext: undefined,
      });
      continue;
    }

    const previous = steps.at(-1);
    if (
      request.injectedSteering &&
      call.status === "failed" &&
      previous?.status === "failed" &&
      previous.name === call.name &&
      sameJson(previous.input, call.input)
    ) {
      continue;
    }

    steps.push(estimated(call));
  }

  const status = steps.at(-1)?.status === "failed" ? "failed" : "completed";
  const lineage: TraceForkLineage = {
    parentSessionId: parent.sessionId,
    branchStepIndex: branch,
    ...(patchedName !== undefined ? { overrideToolName: patchedName } : {}),
    ...(hasOverride ? { overrideToolOutput: request.overrideToolOutput } : {}),
    ...(request.injectedSteering ? { injectedSteering: request.injectedSteering } : {}),
    ...(request.modelOverride ? { modelOverride: request.modelOverride } : {}),
    ...(request.promptPrefix ? { promptPrefix: request.promptPrefix } : {}),
    createdAt: now.toISOString(),
  };

  const userPrompts = parent.userPrompts.map((prompt, i) =>
    i === 0 && request.promptPrefix ? `${request.promptPrefix}\n\n${prompt}` : prompt,
  );

  return buildTrace({
    sessionId: options.sessionId ?? forkSessionId(parent.sessionId, request, now),
    title: request.title ?? `Fork of “${truncate(parent.title, 60)}” @ step ${branch}`,
    agentName: parent.agentName,
    model: request.modelOverride ?? parent.model,
    createdAt: now.toISOString(),
    userPrompts,
    assistantReplies: [options.reply ?? synthesizeReply(parent, steps, status, branch, request)],
    steps,
    status,
    ...(options.isSample ? { isSample: true } : {}),
    ...(parent.scenarioTag ? { scenarioTag: parent.scenarioTag } : {}),
    fork: lineage,
  });
}

/**
 * {@link buildCounterfactualFork} as a traced Effect (`time-travel.fork` span).
 * A request the simulator can't apply fails with a typed {@link ForkError}.
 */
export const buildCounterfactualForkEffect = (
  parent: TraceRecord,
  request: ForkRequest,
  options: CounterfactualOptions = {},
): Effect.Effect<TraceRecord, ForkError> =>
  Effect.try({
    try: () => buildCounterfactualFork(parent, request, options),
    catch: (cause) =>
      new ForkError({
        parentSessionId: parent.sessionId,
        reason: cause instanceof Error ? cause.message : String(cause),
        cause,
      }),
  }).pipe(
    Effect.withSpan("time-travel.fork", {
      attributes: { parentSessionId: parent.sessionId, branchStepIndex: request.branchStepIndex, simulated: true },
    }),
  );

/** A unique, readable fork id: `<parent>--fork-<hash>`. */
export function forkSessionId(parentSessionId: string, request: ForkRequest, now: Date): string {
  const hash = createHash("sha256")
    .update(`${parentSessionId}\n${JSON.stringify(request)}\n${now.toISOString()}\n${Math.random()}`)
    .digest("hex")
    .slice(0, 10);
  return `${parentSessionId}--fork-${hash}`;
}

function synthesizeReply(
  parent: TraceRecord,
  steps: readonly StepInput[],
  status: "completed" | "failed",
  branch: number,
  request: ForkRequest,
): string {
  const parentReply = parent.assistantReplies.at(-1) ?? "";
  if (status === parent.status && parentReply) return parentReply;
  if (status === "failed") {
    const failed = steps.at(-1);
    return `Counterfactual replay from step ${branch} still failed at ${failed?.name ?? "the last step"}: ${failed?.error ?? "unknown error"}.`;
  }
  const patched = request.overrideToolOutput !== undefined ? steps[branch] : undefined;
  const parts = [`Counterfactual replay from step ${branch} completed in ${steps.length} tool steps.`];
  if (patched) parts.push(`${patched.name} returned ${previewOf({ output: patched.output }, 120) ?? "the patched output"}.`);
  if (request.injectedSteering) parts.push(`Steering applied: “${truncate(request.injectedSteering, 120)}”.`);
  if (request.modelOverride) parts.push(`Model: ${request.modelOverride}.`);
  return parts.join(" ");
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function clamp(n: number, min: number, max: number): number {
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : min;
}
