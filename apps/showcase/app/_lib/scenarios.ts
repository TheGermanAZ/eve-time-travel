/**
 * The live session's scenario buttons. Each prompt starts with a `[scenario:<id>]` tag: the chat
 * shows it as a badge, and the offline mock model (`agent/lib/mock-model.ts`) scripts each one.
 */
export interface Scenario {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly prompt: string;
}

export const SCENARIOS: readonly Scenario[] = [
  {
    id: "healthy-check",
    label: "Healthy check",
    hint: "checkout-api baseline",
    prompt:
      "[scenario:healthy-check] Run a healthy check on checkout-api: call fetch_service_telemetry and check_release_health for it, then give me the release verdict with the numbers you used.",
  },
  {
    id: "flaky-api",
    label: "Flaky API 503",
    hint: "payments-worker upstream",
    prompt:
      "[scenario:flaky-api] Simulate a flaky upstream: call query_error_logs for payments-worker with flaky: true. Report the failure plainly and tell me which step I should fork in Time Travel.",
  },
  {
    id: "context-bloat",
    label: "Context bloat + Code Mode",
    hint: "QuickJS VM savings",
    prompt:
      "[scenario:context-bloat] Context bloat + Code Mode compare: first call fetch_service_telemetry for edge-gateway with bloated: true directly, then use workflow (Code Mode) to fetch telemetry and bloated error logs for all five services, filter inside the program, and return only the top 3 hotspots by error rate. Compare how much context each approach used.",
  },
  {
    id: "gated-patch",
    label: "Gated patch",
    hint: "gated_patch approval",
    prompt:
      "[scenario:gated-patch] checkout-api is burning its error budget. Find the cause with telemetry and logs, then propose the least risky mitigation through gated_patch and wait for my approval.",
  },
];
