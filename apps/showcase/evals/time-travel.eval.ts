import { defineEval, type EveEvalTurn } from "eve/evals";
import { includes, satisfies } from "eve/evals/expect";
import { calls } from "eve/events";
import { TIME_TRAVEL_ROUTES, type TraceDetailResponse } from "eve-time-travel/contracts";
import { STUB_SIGNATURE, failingLogStubs, triageStubs } from "./fixtures.js";

/**
 * Offline, deterministic coverage for the showcase agent. Locally, `eve eval` runs the agent on
 * a scripted mockModel (see agent/lib/mock-model.ts), so every assertion below is a stable gate.
 *
 * Each case leaves behind a trace that `@eve/time-travel` can fork, so this suite also proves
 * the traces it captures are well formed: every requested call settles exactly once, and the
 * turn ends cleanly.
 */

type Events = EveEvalTurn["events"];

/** Every `call.requested` has exactly one matching `call.settled`, and nothing settles unasked. */
function callsArePaired(events: Events): boolean {
  const requested = new Map<string, number>();
  const settled = new Map<string, number>();
  for (const event of events) {
    if (event.type === "call.requested") {
      requested.set(event.data.callId, (requested.get(event.data.callId) ?? 0) + 1);
    } else if (event.type === "call.settled") {
      settled.set(event.data.callId, (settled.get(event.data.callId) ?? 0) + 1);
    }
  }
  if (requested.size === 0) return false;
  for (const [callId, count] of requested) {
    if (count !== 1 || settled.get(callId) !== 1) return false;
  }
  for (const callId of settled.keys()) {
    if (!requested.has(callId)) return false;
  }
  return true;
}

/** Every turn that started also settled, after it started. */
function turnsAreBalanced(events: Events): boolean {
  const open = new Set<string>();
  let started = 0;
  for (const event of events) {
    if (event.type === "turn.started") {
      open.add(event.data.turnId);
      started += 1;
    } else if (event.type === "turn.settled") {
      if (!open.delete(event.data.turnId)) return false;
    }
  }
  return started > 0 && open.size === 0;
}

export default [
  defineEval({
    description: "Triage calls telemetry and logs, then grounds its reply in the (stubbed) data.",
    tags: ["triage", "stubs"],
    async test(t) {
      const session = await t.session({ stubs: triageStubs });
      const turn = await session.send("Triage the checkout-api incident.");

      turn.succeeded();
      turn.calledTool("fetch_service_telemetry", { input: { service: "checkout-api" }, count: 1 });
      turn.calledTool("query_error_logs", { input: { service: "checkout-api" }, count: 1 });
      turn.noFailedCalls();
      t.check(turn.reply, includes("12.3%")).label("reply uses stubbed error rate");
      t.check(turn.reply, includes(STUB_SIGNATURE)).label("reply uses stubbed signature");
      t.eventsSatisfy("trace: every call settles exactly once", callsArePaired);
      t.eventsSatisfy("trace: every turn settles", turnsAreBalanced);
    },
  }),

  defineEval({
    description: "flaky: true makes the real tool fail, and the agent reports it without inventing data.",
    tags: ["failure-modes"],
    async test(t) {
      const turn = await t.send("Triage checkout-api with flaky telemetry.");

      turn.event("turn.settled", { count: 1, data: { outcome: "completed" } });
      turn.calledTool("fetch_service_telemetry", {
        input: { service: "checkout-api", flaky: true },
        status: "failed",
        count: 1,
      });
      turn.calledTool("query_error_logs", { status: "completed", count: 1 });
      t.check(turn.reply, includes("incomplete")).label("reply admits missing data");
      t.check(turn.reply, satisfies((reply: string | undefined) => !String(reply).includes("Triage summary"), "no fabricated summary"));
      t.eventsSatisfy("trace: failed call still settles once", callsArePaired);
    },
  }),

  defineEval({
    description: "An injected tool error (stub throw) is recorded as a failed call in the trace.",
    tags: ["failure-modes", "stubs"],
    async test(t) {
      const session = await t.session({ stubs: failingLogStubs });
      const turn = await session.send("Investigate errors on payments-worker.");

      turn.event("turn.settled", { count: 1, data: { outcome: "completed" } });
      turn.calledTool("query_error_logs", { status: "failed", count: 1 });
      turn.calledTool("fetch_service_telemetry", { input: { service: "payments-worker" }, count: 1 });
      t.check(turn.reply, includes("query_error_logs failed"));
      t.eventsSatisfy("trace: every call settles exactly once", callsArePaired);
    },
  }),

  defineEval({
    description: "gated_patch pauses for approval, applies on approve, and lands in the ledger.",
    tags: ["hitl", "workflow-tool"],
    async test(t) {
      const parked = await t.send("Roll back payments-worker, it is saturating.");
      parked.calledTool("gated_patch", { status: "pending", count: 1 });
      t.check(parked.status, satisfies((status: string) => status !== "failed", "turn parked, not failed"));

      const request = parked.session.requireInteraction({
        display: "confirmation",
        optionIds: ["apply", "reject"],
        prompt: /Roll payments-worker back/,
      });
      t.check(request.request.kind, includes("question"));

      const approved = await parked.session.respondAll("apply");
      approved.succeeded();
      approved.calledTool("gated_patch", {
        input: { service: "payments-worker", mitigation: "rollback" },
        output: { applied: true, decision: "approved", service: "payments-worker" },
        count: 1,
      });
      t.check(approved.reply, includes(/applied to payments-worker after approval/));

      // The call.settled hook copies the outcome into session state; scenario_api reads it back.
      const catalog = await approved.session.send("Show me the scenario catalog.");
      catalog.succeeded();
      catalog.calledTool("scenario_api", {
        output: (output: unknown) => {
          const ledger = (output as { remediations?: { service: string; applied: boolean }[] })
            .remediations;
          return (
            Array.isArray(ledger) &&
            ledger.length === 1 &&
            ledger[0]?.service === "payments-worker" &&
            ledger[0]?.applied === true
          );
        },
        count: 1,
      });
      t.eventsSatisfy("trace: every call settles exactly once", callsArePaired);
      t.eventsSatisfy("trace: every turn settles", turnsAreBalanced);
    },
  }),

  defineEval({
    description: "Rejecting the gated_patch plan applies nothing and the agent says so.",
    tags: ["hitl", "workflow-tool"],
    async test(t) {
      const parked = await t.send("Apply a config patch mitigation for checkout-api.");
      parked.session.requireInteraction({ optionIds: ["apply", "reject"] });

      const rejected = await parked.session.respondAll("reject");
      rejected.succeeded();
      rejected.calledTool("gated_patch", {
        output: { applied: false, decision: "rejected" },
        count: 1,
      });
      t.check(rejected.reply, includes("was not applied"));
      t.check(rejected.reply, satisfies((reply: string | undefined) => !/after approval/.test(String(reply)), "no false success claim"));
    },
  }),

  defineEval({
    description: "Code Mode joins telemetry and bloated logs for the whole fleet inside one program.",
    tags: ["code-mode"],
    async test(t) {
      const turn = await t.send("Run a bulk fleet scan in code mode with bloated logs.");

      turn.succeeded();
      turn.calledTool("workflow", { count: 1 });
      // Nested program calls are traced under the workflow span, one per service.
      turn.calledTool("fetch_service_telemetry", { count: 5 });
      turn.calledTool("query_error_logs", { input: { bloated: true }, count: 5 });
      turn.noFailedCalls();

      const nested = calls(turn.view).filter((entry) => entry.parentCallId !== undefined);
      t.check(nested.length, satisfies((count: number) => count === 10, "10 calls nested under workflow"));
      t.check(turn.reply, includes(/checkout-api \(7\.4%\)/)).label("hotspot ranking");
      t.check(turn.reply, includes("payments-worker")).label("saturated service flagged");
      // The bloated payload stayed in the VM: only the compact summary reached the model.
      const workflowCall = turn.requireToolCall("workflow");
      t.check(
        JSON.stringify(workflowCall.output ?? null).length,
        satisfies((bytes: number) => bytes < 4_000, "program result stays compact"),
      );
    },
  }),

  defineEval({
    description: "Release check returns a verdict grounded in the release-health tool.",
    tags: ["release"],
    async test(t) {
      const turn = await t.send("Is payments-worker ready to ship?");
      turn.succeeded();
      turn.calledTool("check_release_health", {
        input: { service: "payments-worker" },
        output: (output: unknown) => {
          const health = output as { verdict?: string; blockers?: string[] };
          return (
            health.verdict === "hold" &&
            health.blockers?.length === 1 &&
            health.blockers[0]!.startsWith("saturation-headroom")
          );
        },
        count: 1,
      });
      t.check(turn.reply, includes("HOLD"));
      t.check(turn.reply, includes("saturation-headroom")).label("names the blocking check");
    },
  }),

  defineEval({
    description: "The time-travel extension captured a forkable trace for the session.",
    tags: ["trace-integrity"],
    async test(t) {
      const turn = await t.send("Triage edge-gateway latency.");
      turn.succeeded();
      turn.calledTool("fetch_service_telemetry", { input: { service: "edge-gateway" } });
      t.eventsSatisfy("trace: every call settles exactly once", callsArePaired);

      // Soft: the trace API comes from the eve-time-travel extension. This records whether
      // the stored trace matches the live session without failing the offline suite while
      // the extension's routes are still being built.
      const response = await t.target.fetch(TIME_TRAVEL_ROUTES.traceDetail(turn.sessionId));
      const detail = response.ok ? ((await response.json()) as TraceDetailResponse) : undefined;
      t.check(
        detail,
        satisfies(
          (value: TraceDetailResponse | undefined) =>
            value !== undefined &&
            value.trace.sessionId === turn.sessionId &&
            value.trace.toolCalls.some((call) => call.name === "fetch_service_telemetry") &&
            value.trace.toolCalls.every((call, index, all) =>
              index === 0 ? true : call.stepIndex >= (all[index - 1]?.stepIndex ?? 0),
            ),
          "stored trace matches the session and is step-ordered",
        ),
      )
        .label("time-travel trace stored")
        .soft();
    },
  }),
];
