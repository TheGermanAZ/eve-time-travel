import { Schema } from "effect";
import { defineTool } from "eve/tools";
import { toEveSchema } from "../lib/effect-schema";
import { RemediationLedgerService, remediationRuntime } from "../lib/remediation-ledger";
import { SERVICES, profileOf } from "../lib/scenario-data";

/**
 * The scenario catalog: which services exist, how to trigger the flaky and bloated failure
 * modes, and which remediations this session already ran through `gated_patch`.
 * The triage tools themselves are `fetch_service_telemetry`, `query_error_logs`, and
 * `check_release_health` (defined in `lib/scenario-api.ts`).
 */
export default defineTool({
  description:
    "Describe the demo environment: services with owners and versions, the failure modes " +
    "(flaky: true, bloated: true) every triage tool accepts, and remediations applied so far " +
    "in this session.",
  // No input. `Schema.Struct({})` would emit a non-object JSON Schema, so accept any object.
  inputSchema: toEveSchema(Schema.Record(Schema.String, Schema.Unknown)),
  async execute() {
    return {
      services: SERVICES.map((name) => {
        const profile = profileOf(name);
        return {
          name,
          owner: profile.owner,
          deployedVersion: profile.version,
          candidateVersion: profile.candidate,
        };
      }),
      tools: ["fetch_service_telemetry", "query_error_logs", "check_release_health", "gated_patch"],
      failureModes: {
        flaky:
          "Pass flaky: true to any triage tool to make it fail with an upstream 503. " +
          "Fork the failed step in Time Travel and override its output to replay the turn.",
        bloated:
          "Pass bloated: true to return thousands of rows and spike the context window. " +
          "Compare with the same request run through `workflow` Code Mode.",
      },
      remediations: remediationRuntime.runSync(RemediationLedgerService.use((ledger) => ledger.list)),
    };
  },
});
