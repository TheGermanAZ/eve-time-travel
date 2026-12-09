import type { ToolUIPart } from "ai";
import type { EveToolPart } from "eve/react";

/** eve's call lifecycle, as `eve/react` reports it on a tool part. */
export type EveToolState = EveToolPart["state"];

/** The AI SDK tool lifecycle that AI Elements' `Tool`/`Confirmation` components render. */
export type AiToolState = ToolUIPart["state"];

const EVE_TO_AI_STATE = {
  streaming: "input-streaming",
  requested: "input-available",
  running: "input-available",
  approval: "approval-requested",
  // A blocked call waits on a person (an interaction it raised), which AI Elements shows as a pending approval.
  blocked: "approval-requested",
  completed: "output-available",
  failed: "output-error",
  rejected: "output-denied",
  // A cancelled call never produced output; render it as a settled error rather than a denial.
  cancelled: "output-error",
} as const satisfies Record<EveToolState, AiToolState>;

/** Maps an eve tool part's `state` onto the AI SDK `ToolUIPart["state"]` AI Elements understands. */
export function mapEveToolState(state: EveToolState): AiToolState {
  return EVE_TO_AI_STATE[state];
}

/** True while the call has not settled yet (input streaming, queued, running, or waiting on a person). */
export function isEveToolPending(state: EveToolState): boolean {
  const mapped = mapEveToolState(state);
  return mapped === "input-streaming" || mapped === "input-available" || mapped === "approval-requested";
}
