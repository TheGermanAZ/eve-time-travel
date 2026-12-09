import { Context, Data, Effect, Layer, ManagedRuntime, Schema } from "effect";
import { defineState } from "eve/context";

export const RemediationDecisionSchema = Schema.Literals(["approved", "rejected", "withdrawn", "unavailable"]);

export const RemediationRecordSchema = Schema.Struct({
  callId: Schema.String,
  patchId: Schema.String,
  service: Schema.String,
  mitigation: Schema.String,
  applied: Schema.Boolean,
  decision: RemediationDecisionSchema,
});

/** One mitigation that went through `gated_patch`, approved or not. */
export interface RemediationRecord extends Schema.Schema.Type<typeof RemediationRecordSchema> {}

/**
 * The part of a `gated_patch` output the ledger reads. Only `patchId` is required; the
 * rest fall back to `"unknown"` / `false` / `"unavailable"` when absent.
 */
export const GatedPatchOutcomeSchema = Schema.Struct({
  patchId: Schema.String,
  service: Schema.optionalKey(Schema.String),
  mitigation: Schema.optionalKey(Schema.String),
  applied: Schema.optionalKey(Schema.Boolean),
  decision: Schema.optionalKey(RemediationDecisionSchema),
});

/** A settled `gated_patch` call whose output isn't a remediation outcome. */
export class InvalidGatedPatchOutputError extends Data.TaggedError("InvalidGatedPatchOutputError")<{
  readonly callId: string;
  readonly issue: string;
}> {
  override get message(): string {
    return `gated_patch call ${this.callId} returned an unexpected output: ${this.issue}`;
  }
}

/**
 * Session-durable ledger of `gated_patch` outcomes. `gated_patch` can't write it (`defineState`
 * throws inside a "use step" function), so `hooks/remediation-ledger.ts` appends to it on
 * `call.settled`, and `scenario_api` reads it back.
 */
export const remediationLedger = defineState<readonly RemediationRecord[]>(
  "showcase.remediation-ledger",
  () => [],
);

export interface RemediationLedgerApi {
  /** Every recorded remediation, oldest first. */
  readonly list: Effect.Effect<readonly RemediationRecord[]>;
  /** Appends `entry` unless its call is already recorded; succeeds with whether it was added. */
  record(entry: RemediationRecord): Effect.Effect<boolean>;
}

export class RemediationLedgerService extends Context.Service<RemediationLedgerService, RemediationLedgerApi>()(
  "showcase/RemediationLedgerService",
) {}

/** The ledger backed by eve session state. Must run inside an eve handler, where state is bound. */
export const RemediationLedgerLive = Layer.succeed(RemediationLedgerService, {
  list: Effect.sync(() => remediationLedger.get()),
  record: (entry) =>
    Effect.sync(() => {
      let added = false;
      remediationLedger.update((ledger) => {
        if (ledger.some((existing) => existing.callId === entry.callId)) return ledger;
        added = true;
        return [...ledger, entry];
      });
      return added;
    }),
});

/**
 * Runtime for ledger programs. Run them with `runSync` from hook and tool handlers so they
 * execute on the handler's own call stack, where eve's session state is bound. Never use it
 * from a "use workflow" body: workflow bodies stay deterministic and Effect-free.
 */
export const remediationRuntime = ManagedRuntime.make(RemediationLedgerLive);

/** Decodes a settled `gated_patch` output and records it in the ledger. */
export const recordGatedPatchOutcome = (callId: string, output: unknown) =>
  Effect.gen(function* () {
    const outcome = yield* Schema.decodeUnknownEffect(GatedPatchOutcomeSchema)(output).pipe(
      Effect.mapError((error) => new InvalidGatedPatchOutputError({ callId, issue: error.message })),
    );
    const ledger = yield* RemediationLedgerService;
    return yield* ledger.record({
      callId,
      patchId: outcome.patchId,
      service: outcome.service ?? "unknown",
      mitigation: outcome.mitigation ?? "unknown",
      applied: outcome.applied === true,
      decision: outcome.decision ?? "unavailable",
    });
  }).pipe(Effect.withSpan("showcase.remediation-ledger.record", { attributes: { callId } }));
