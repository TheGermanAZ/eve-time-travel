/**
 * Deterministic offline stand-in for the `auto()` router, used when `eve eval` runs locally
 * (`EVE_EVALUATION=1`) or when `SHOWCASE_MOCK_MODEL=1` is set for an offline `eve dev` demo.
 *
 * It scripts the same tool paths a real model takes for each scenario, so evals exercise
 * real tools, Code Mode, the gated_patch approval flow, and trace capture with no API keys.
 */
import { mockModel, type MockModelRequest, type MockModelResponse } from "eve/evals";
import { SERVICES, type ServiceName } from "./scenario-data";

type Scenario = "remediate" | "fleet" | "release" | "triage" | "catalog" | "chat";

function detectScenario(message: string): Scenario {
  if (/\b(patch|mitigat\w*|remediat\w*|roll ?back|fix it)\b/.test(message)) return "remediate";
  if (/\b(code mode|bulk|fleet|all services|every service|join)\b/.test(message)) return "fleet";
  if (/\b(release|ready|readiness|ship|canary|go\/no-go)\b/.test(message)) return "release";
  if (/\b(triage|incident|investigate|errors?|latency|telemetry|logs?|why)\b/.test(message)) {
    return "triage";
  }
  if (/\b(scenario|catalog|services|what can you)\b/.test(message)) return "catalog";
  return "chat";
}

function detectService(message: string): ServiceName {
  return SERVICES.find((service) => message.includes(service)) ?? "checkout-api";
}

/** Program the mock sends to `workflow`: a bulk telemetry x logs join inside the VM. */
function fleetProgram(bloated: boolean): string {
  return [
    `const services = ${JSON.stringify(SERVICES)};`,
    "const telemetry = await Promise.all(",
    "  services.map((service) => tools.fetch_service_telemetry({ service })),",
    ");",
    "const logs = await Promise.all(",
    `  services.map((service) => tools.query_error_logs({ service, limit: 50${bloated ? ", bloated: true" : ""} })),`,
    ");",
    "const rawLogBytes = JSON.stringify(logs).length;",
    "const joined = services.map((service, index) => ({",
    "  service,",
    "  errorRate: telemetry[index].errorRate,",
    "  p95Ms: telemetry[index].p95Ms,",
    "  saturation: telemetry[index].saturation,",
    "  errors: logs[index].total,",
    "  topSignature: logs[index].topSignatures[0]?.signature ?? null,",
    "}));",
    "const hotspots = joined",
    "  .filter((row) => row.errorRate > 0.02 || row.saturation > 0.8)",
    "  .sort((a, b) => b.errorRate - a.errorRate);",
    "console.log(`scanned ${services.length} services, kept ${hotspots.length} hotspots`);",
    "return { scanned: services.length, rawLogBytes, hotspots };",
  ].join("\n");
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function percent(value: unknown): string {
  return typeof value === "number" ? `${Math.round(value * 1000) / 10}%` : "unknown";
}

function respond(request: MockModelRequest): MockModelResponse | string {
  const message = (request.lastUserMessage ?? "").toLowerCase();
  const scenario = detectScenario(message);
  const service = detectService(message);
  const flaky = /\bflaky\b/.test(message);
  const bloated = /\bbloat(ed)?\b/.test(message);

  // Tool calls get ids keyed by the user message, so results from earlier turns don't count.
  const prefix = `mock-${request.userMessageCount}-`;
  const results = request.toolResults.filter((result) => result.id.startsWith(prefix));
  const resultOf = (name: string) => results.find((result) => result.name === name);
  const call = (name: string, input: Record<string, unknown>) => ({
    id: `${prefix}${name}`,
    name,
    input,
  });
  const modes = { ...(flaky ? { flaky: true } : {}), ...(bloated ? { bloated: true } : {}) };

  switch (scenario) {
    case "triage": {
      if (results.length === 0) {
        return {
          text: `Pulling telemetry and error logs for ${service}.`,
          toolCalls: [
            call("fetch_service_telemetry", { service, ...modes }),
            call("query_error_logs", { service, limit: 20, ...(bloated ? { bloated: true } : {}) }),
          ],
        };
      }
      const failed = results.filter((result) => result.isError);
      if (failed.length > 0) {
        return (
          `Triage for ${service} is incomplete: ${failed.map((result) => result.name).join(", ")} ` +
          `failed (upstream unavailable). Retry without flaky mode, or fork this step in Time ` +
          `Travel and override the failed tool output to see how the triage would continue.`
        );
      }
      const telemetry = asRecord(resultOf("fetch_service_telemetry")?.output);
      const logs = asRecord(resultOf("query_error_logs")?.output);
      const top = asRecord((logs.topSignatures as unknown[] | undefined)?.[0]);
      return (
        `Triage summary for ${service}: error rate ${percent(telemetry.errorRate)}, ` +
        `p95 ${String(telemetry.p95Ms)}ms, saturation ${percent(telemetry.saturation)}. ` +
        `Top error signature: ${String(top.signature ?? "none")} (${String(top.count ?? 0)} events). ` +
        `Recommended next step: propose a mitigation through gated_patch for human approval.`
      );
    }

    case "fleet": {
      const program = resultOf("workflow");
      if (!program) {
        return {
          text: "Running one Code Mode program to join telemetry and logs across every service.",
          toolCalls: [call("workflow", { js: fleetProgram(bloated) })],
        };
      }
      if (program.isError) return `The fleet scan program failed: ${JSON.stringify(program.output)}`;
      const result = asRecord(asRecord(program.output).result);
      const hotspots = (result.hotspots as Record<string, unknown>[] | undefined) ?? [];
      return (
        `Fleet scan complete: ${String(result.scanned)} services scanned in one Code Mode program, ` +
        `${hotspots.length} hotspots: ${hotspots.map((row) => `${String(row.service)} (${percent(row.errorRate)})`).join(", ")}. ` +
        `Raw log bytes kept in the VM: ${String(result.rawLogBytes)}.`
      );
    }

    case "release": {
      const health = resultOf("check_release_health");
      if (!health) {
        return {
          text: `Checking release readiness for ${service}.`,
          toolCalls: [call("check_release_health", { service, ...modes })],
        };
      }
      if (health.isError) {
        return `Release check for ${service} failed: the release controller is unavailable. Verdict: unknown.`;
      }
      const output = asRecord(health.output);
      const blockers = (output.blockers as string[] | undefined) ?? [];
      return (
        `Release verdict for ${service} ${String(output.candidateVersion)}: ` +
        `${String(output.verdict).toUpperCase()}. ` +
        (blockers.length > 0 ? `Blockers: ${blockers.join("; ")}.` : "No blockers.")
      );
    }

    case "remediate": {
      const patch = resultOf("gated_patch");
      if (!patch) {
        const mitigation = /roll ?back/.test(message)
          ? "rollback"
          : /scale/.test(message)
            ? "scale_out"
            : /flag/.test(message)
              ? "feature_flag_off"
              : "config_patch";
        return {
          text: `Preparing a ${mitigation} for ${service}; it needs your approval before it runs.`,
          toolCalls: [
            call("gated_patch", {
              service,
              mitigation,
              reason: `Requested by operator: ${request.lastUserMessage ?? "mitigation"}`.slice(0, 500),
            }),
          ],
        };
      }
      const output = asRecord(patch.output);
      if (patch.isError) return `The mitigation for ${service} failed before it was applied.`;
      return output.applied === true
        ? `Mitigation ${String(output.patchId)} applied to ${service} after approval. ${String(output.verification ?? "")}`.trim()
        : `Mitigation ${String(output.patchId)} was not applied to ${service} (${String(output.decision)}). No changes were made.`;
    }

    case "catalog": {
      const catalog = resultOf("scenario_api");
      if (!catalog) return { toolCalls: [call("scenario_api", {})] };
      const services = (asRecord(catalog.output).services as { name: string }[] | undefined) ?? [];
      return `Demo services: ${services.map((entry) => entry.name).join(", ")}. Add "flaky" or "bloated" to any request to trigger a failure mode.`;
    }

    case "chat":
      return (
        "I'm the release-readiness and triage assistant. Ask me to triage a service, check " +
        "release readiness, scan the fleet with Code Mode, or propose a gated mitigation."
      );
  }
}

export const showcaseMockModel = mockModel({
  provider: "showcase-fixtures",
  modelId: "triage-script",
  respond,
});
