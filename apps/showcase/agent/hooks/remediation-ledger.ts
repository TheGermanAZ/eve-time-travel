import { Effect } from "effect";
import { call } from "eve/events";
import { defineHook } from "eve/hooks";
import { recordGatedPatchOutcome, remediationRuntime } from "../lib/remediation-ledger";

// Persists gated_patch outcomes into session state. The workflow tool's steps can't touch
// defineState, so the settled call's output is read back from the session view instead.
export default defineHook({
  events: {
    "call.settled"(event, ctx) {
      const finished = call(ctx.view, event.data.callId);
      if (finished?.name !== "gated_patch" || finished.state !== "completed") return;
      // runSync keeps the ledger write on this handler's stack, where session state is bound.
      // An output that isn't a remediation outcome is skipped, as before.
      remediationRuntime.runSync(
        recordGatedPatchOutcome(finished.callId, finished.output).pipe(
          Effect.catchTag("InvalidGatedPatchOutputError", () => Effect.succeed(false)),
        ),
      );
    },
  },
});
