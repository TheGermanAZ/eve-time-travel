import { Schema } from "effect";
import { defineWorkflowTool } from "eve/tools";
import { toEveSchema } from "../lib/effect-schema";
import {
  MITIGATIONS,
  SCENARIO_CLOCK,
  SERVICES,
  planMitigation,
  type Mitigation,
  type MitigationPlan,
  type ServiceName,
} from "../lib/scenario-data";

const GatedPatchInput = Schema.Struct({
  service: Schema.Literals(SERVICES),
  mitigation: Schema.Literals(MITIGATIONS),
  reason: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)).annotate({
    description: "Evidence from telemetry or logs.",
  }),
});

const APPLY_OPTION = "apply";
const REJECT_OPTION = "reject";

/**
 * Human-approved remediation. The workflow body prepares a mitigation plan in a durable step,
 * pauses (holding no compute) on a confirmation question, and applies the plan only when a
 * person picks "Apply". The outcome becomes this call's output; `hooks/remediation-ledger.ts`
 * saves it to session state on `call.settled`.
 *
 * The input schema is an Effect `Schema`, decoded by eve before the workflow starts. The
 * `"use workflow"` body itself stays plain and deterministic: it never runs an Effect
 * runtime or touches Node APIs, because it replays in a sandbox. Side effects live in the
 * `"use step"` functions below.
 */
export default defineWorkflowTool({
  description:
    "Propose a production mitigation for a service (rollback, feature flag off, scale out, or " +
    "config patch) and apply it only after a human approves the plan. Always use this tool for " +
    "remediation; never claim a fix is applied unless this tool returns applied: true.",
  inputSchema: toEveSchema(GatedPatchInput),
  async execute({ service, mitigation, reason }, ctx) {
    "use workflow";
    const plan = await prepareMitigation(service, mitigation, reason);

    const answer = await ctx.ask({
      title: `Approve ${plan.mitigation} for ${plan.service}?`,
      prompt: [
        plan.summary,
        "",
        ...plan.steps.map((step, index) => `${index + 1}. ${step}`),
        "",
        `Risk: ${plan.risk} · Blast radius: ${plan.blastRadius}`,
        `Rollback: ${plan.rollbackPlan}`,
        `Reason: ${reason}`,
      ].join("\n"),
      display: "confirmation",
      options: [
        { id: APPLY_OPTION, label: "Apply mitigation", style: "primary" },
        { id: REJECT_OPTION, label: "Reject", style: "danger" },
      ],
    });

    if (answer.status !== "answered" || answer.optionId !== APPLY_OPTION) {
      return {
        patchId: plan.patchId,
        service: plan.service,
        mitigation: plan.mitigation,
        applied: false,
        decision:
          answer.status === "answered"
            ? ("rejected" as const)
            : answer.status === "cancelled"
              ? ("withdrawn" as const)
              : ("unavailable" as const),
        summary: plan.summary,
      };
    }

    const result = await applyMitigation(plan);
    return {
      patchId: plan.patchId,
      service: plan.service,
      mitigation: plan.mitigation,
      applied: true,
      decision: "approved" as const,
      summary: plan.summary,
      appliedAt: result.appliedAt,
      verification: result.verification,
    };
  },
});

async function prepareMitigation(
  service: ServiceName,
  mitigation: Mitigation,
  reason: string,
): Promise<MitigationPlan> {
  "use step";
  return planMitigation(service, mitigation, reason);
}

async function applyMitigation(plan: MitigationPlan) {
  "use step";
  // A real integration would call the deploy or flag API here with plan.patchId as the
  // idempotency key, so a retried step can't apply the mitigation twice. The demo records a
  // fixed scenario timestamp to keep traces reproducible.
  return {
    appliedAt: SCENARIO_CLOCK,
    verification: `${plan.steps.length} steps applied for ${plan.patchId}; monitoring for 10 minutes.`,
  };
}
