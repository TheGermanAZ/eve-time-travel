import { call } from "eve/events";
import { defineHook } from "eve/hooks";
import { remediationLedger, type RemediationRecord } from "../lib/remediation-ledger";

// Persists gated_patch outcomes into session state. The workflow tool's steps can't touch
// defineState, so the settled call's output is read back from the session view instead.
export default defineHook({
  events: {
    "call.settled"(event, ctx) {
      const finished = call(ctx.view, event.data.callId);
      if (finished?.name !== "gated_patch" || finished.state !== "completed") return;
      const output = finished.output as Partial<Omit<RemediationRecord, "callId">> | undefined;
      if (!output || typeof output.patchId !== "string") return;
      const record: RemediationRecord = {
        callId: finished.callId,
        patchId: output.patchId,
        service: String(output.service ?? "unknown"),
        mitigation: String(output.mitigation ?? "unknown"),
        applied: output.applied === true,
        decision: output.decision ?? "unavailable",
      };
      remediationLedger.update((ledger) =>
        ledger.some((entry) => entry.callId === record.callId) ? ledger : [...ledger, record],
      );
    },
  },
});
