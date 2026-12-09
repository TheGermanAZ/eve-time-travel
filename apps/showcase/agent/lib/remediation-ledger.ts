import { defineState } from "eve/context";

/** One mitigation that went through `gated_patch`, approved or not. */
export interface RemediationRecord {
  readonly callId: string;
  readonly patchId: string;
  readonly service: string;
  readonly mitigation: string;
  readonly applied: boolean;
  readonly decision: "approved" | "rejected" | "withdrawn" | "unavailable";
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
