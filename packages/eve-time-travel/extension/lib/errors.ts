import { Data } from "effect";

// Typed failures for the time-travel extension. Each one is a yieldable `Data.TaggedError`,
// so programs recover with `Effect.catchTag("TraceNotFoundError", ...)` and the compiler tracks
// what can still fail. Every error also carries a human-readable `message`: when an Effect
// program run by a tool fails, eve reports `error.message` to the model.

/** No stored trace has this session id. */
export class TraceNotFoundError extends Data.TaggedError("TraceNotFoundError")<{
  readonly sessionId: string;
  /** Which side of a request the missing trace was, for API error codes (`trace_not_found`, `fork_not_found`). */
  readonly subject?: "trace" | "fork";
  /** Appended to the message to tell the caller what to do next. */
  readonly hint?: string;
}> {
  override get message(): string {
    return `No trace for session "${this.sessionId}".${this.hint ? ` ${this.hint}` : ""}`;
  }
}

/** A session id that can't address a trace (empty, or otherwise unusable). */
export class InvalidSessionIdError extends Data.TaggedError("InvalidSessionIdError")<{
  readonly sessionId: string;
  readonly reason: string;
}> {
  override get message(): string {
    return `Invalid session id "${this.sessionId}": ${this.reason}`;
  }
}

/** A Vercel Blob operation failed after retries and the private→public access fallback. */
export class BlobStorageError extends Data.TaggedError("BlobStorageError")<{
  readonly operation: "put" | "get" | "head" | "list" | "del";
  readonly pathname?: string;
  readonly cause: unknown;
}> {
  override get message(): string {
    return `Vercel Blob ${this.operation}${this.pathname ? ` ${this.pathname}` : ""} failed: ${describeCause(this.cause)}`;
  }
}

/** A local filesystem operation on the trace directory failed. */
export class LocalFsStorageError extends Data.TaggedError("LocalFsStorageError")<{
  readonly operation: "mkdir" | "readdir" | "read" | "write" | "rename" | "stat" | "remove";
  readonly path: string;
  readonly cause: unknown;
}> {
  override get message(): string {
    return `Local trace storage ${this.operation} ${this.path} failed: ${describeCause(this.cause)}`;
  }
}

/** Stored bytes are not a valid `TraceRecord` (bad JSON or wrong shape). */
export class TraceDecodeError extends Data.TaggedError("TraceDecodeError")<{
  readonly source: string;
  readonly issue: string;
}> {
  override get message(): string {
    return `Unreadable trace ${this.source}: ${this.issue}`;
  }
}

/** A fork request was invalid or a live fork could not be started. */
export class ForkError extends Data.TaggedError("ForkError")<{
  readonly parentSessionId?: string;
  readonly reason: string;
  readonly cause?: unknown;
}> {
  override get message(): string {
    return `Fork${this.parentSessionId ? ` of "${this.parentSessionId}"` : ""} failed: ${this.reason}`;
  }
}

/** Generating an eval module from a trace threw. */
export class EvalCodegenError extends Data.TaggedError("EvalCodegenError")<{
  readonly sessionId: string;
  readonly cause: unknown;
}> {
  override get message(): string {
    return `Eval codegen for session "${this.sessionId}" failed: ${describeCause(this.cause)}`;
  }
}

/** Every failure the trace store can produce. */
export type TraceStorageError = BlobStorageError | LocalFsStorageError;

function describeCause(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}
