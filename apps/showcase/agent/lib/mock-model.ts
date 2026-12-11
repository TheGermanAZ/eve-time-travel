/**
 * Deterministic offline stand-in for the `auto()` router, used when `eve eval` runs locally
 * (`EVE_EVALUATION=1`) or when `SHOWCASE_MOCK_MODEL=1` is set for the offline demo (`pnpm demo`).
 *
 * It scripts the same tool paths a real model takes, so evals and the demo exercise real tools,
 * Code Mode, the gated_patch approval flow, and trace capture with no API keys:
 *
 * - The UI's scenario prompts (`[scenario:<id>] …`) follow exactly the steps each prompt asks for.
 * - "Ask the debugger" reads the trace with `time_travel__inspect_trace` and reports its findings.
 * - Live forks honor the fork's context: a patched tool output replaces that tool's call, and
 *   steering is acknowledged (and picks the mitigation for a gated patch).
 * - Free text falls back to keyword routing (triage, fleet, release, remediate, catalog).
 */
import { mockModel, type MockModelRequest, type MockModelResponse } from "eve/evals";
import { SERVICES, type ServiceName } from "./scenario-data";

type Intent = "remediate" | "fleet" | "release" | "triage" | "catalog" | "chat";
type ScenarioId = "healthy-check" | "flaky-api" | "context-bloat" | "gated-patch";
type Reply = MockModelResponse | string;

interface ToolResult {
  readonly name: string;
  readonly output: unknown;
  readonly isError: boolean;
}

/** What a live fork told this session about the run it branches from (see the devtools channel). */
export interface ForkContext {
  readonly override?: { readonly tool: string; readonly output: unknown };
  readonly steering?: string;
}

const SCENARIO_TAG = /^\s*\[scenario:([a-z-]+)\]/;
const SCENARIOS: readonly ScenarioId[] = ["healthy-check", "flaky-api", "context-bloat", "gated-patch"];
const DEBUGGER = "time_travel__debugger";
const INSPECT = "time_travel__inspect_trace";

function detectIntent(raw: string): Intent {
  // Tool names arrive with underscores (`query_error_logs`); match their words.
  const message = raw.replace(/_/g, " ");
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

function detectMitigation(text: string): "rollback" | "scale_out" | "feature_flag_off" | "config_patch" | null {
  if (/roll ?back/.test(text)) return "rollback";
  if (/scale/.test(text)) return "scale_out";
  if (/flag/.test(text)) return "feature_flag_off";
  return null;
}

/** Program the mock sends to `workflow` for a fleet scan: a telemetry x logs join inside the VM. */
export function fleetProgram(options: { readonly bloatedLogs: boolean }): string {
  return [
    `const services = ${JSON.stringify(SERVICES)};`,
    "const telemetry = await Promise.all(",
    "  services.map((service) => tools.fetch_service_telemetry({ service })),",
    ");",
    "const logs = await Promise.all(",
    `  services.map((service) => tools.query_error_logs({ service, limit: 50${options.bloatedLogs ? ", bloated: true" : ""} })),`,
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

/**
 * The context-bloat scenario's program: telemetry and bloated error logs for every service, joined
 * and ranked in the VM, returning only the top N. Logs are the bloated half: a program's call
 * results may total at most 8 MiB, and bloated telemetry plus bloated logs for five services
 * would pass that.
 */
export function topHotspotsProgram(top: number): string {
  return [
    `const services = ${JSON.stringify(SERVICES)};`,
    "const telemetry = await Promise.all(services.map((service) => tools.fetch_service_telemetry({ service })));",
    "const logs = await Promise.all(services.map((service) => tools.query_error_logs({ service, limit: 50, bloated: true })));",
    "const rawBytes = JSON.stringify(telemetry).length + JSON.stringify(logs).length;",
    "const rows = services.map((service, index) => ({",
    "  service,",
    "  errorRate: telemetry[index].errorRate,",
    "  p95Ms: telemetry[index].p95Ms,",
    "  saturation: telemetry[index].saturation,",
    "  errors: logs[index].total,",
    "  topSignature: logs[index].topSignatures[0]?.signature ?? null,",
    "}));",
    `const hotspots = rows.sort((a, b) => b.errorRate - a.errorRate).slice(0, ${top});`,
    "console.log(`scanned ${services.length} services, kept the top ${hotspots.length}`);",
    "return { scanned: services.length, rawBytes, hotspots };",
  ].join("\n");
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function percent(value: unknown): string {
  return typeof value === "number" ? `${Math.round(value * 1000) / 10}%` : "unknown";
}

function kb(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function errorText(output: unknown): string {
  if (typeof output === "string") return output;
  const record = asRecord(output);
  const message = record.message ?? record.error ?? asRecord(record.error).message;
  return typeof message === "string" ? message : JSON.stringify(output);
}

/** Parses the context a live fork sends (`liveForkContext` in the extension's devtools channel). */
export function forkContextOf(messages: MockModelRequest["messages"]): ForkContext {
  const text = messages
    .filter((message) => message.role !== "assistant" && message.role !== "tool")
    .map((message) => message.text)
    .join("\n\n");
  if (!/You are re-running a previous session/.test(text)) return {};
  let override: ForkContext["override"];
  const marker = /Use this result for (\S+) instead of calling it again:\n/.exec(text);
  if (marker) {
    const json = leadingJson(text.slice(marker.index + marker[0].length));
    if (json !== undefined) override = { tool: marker[1]!, output: json };
  }
  const steering = /Guidance for this run: ([^\n]+)/.exec(text)?.[1]?.trim();
  return { ...(override ? { override } : {}), ...(steering ? { steering } : {}) };
}

/**
 * Parses the JSON value at the start of `text` and ignores whatever follows it (more context,
 * or the prompt itself). Returns undefined when it doesn't parse, as for an override the channel
 * truncated.
 */
function leadingJson(text: string): unknown {
  const start = text.search(/\S/);
  if (start === -1) return undefined;
  let end = text.length;
  if (text[start] === "{" || text[start] === "[") {
    let depth = 0;
    let inString = false;
    for (let index = start; index < text.length; index += 1) {
      const char = text[index];
      if (inString) {
        if (char === "\\") index += 1;
        else if (char === '"') inString = false;
      } else if (char === '"') inString = true;
      else if (char === "{" || char === "[") depth += 1;
      else if (char === "}" || char === "]") {
        depth -= 1;
        if (depth === 0) {
          end = index + 1;
          break;
        }
      }
    }
  } else {
    end = text.indexOf("\n", start) === -1 ? text.length : text.indexOf("\n", start);
  }
  try {
    return JSON.parse(text.slice(start, end)) as unknown;
  } catch {
    return undefined;
  }
}

export function respond(request: MockModelRequest): Reply {
  const raw = request.lastUserMessage ?? "";
  const message = raw.toLowerCase();
  const fork = forkContextOf(request.messages);

  // Tool calls get ids keyed by the user message, so results from earlier turns don't count.
  const prefix = `mock-${request.userMessageCount}-`;
  const results: ToolResult[] = request.toolResults.filter((result) => result.id.startsWith(prefix));
  // A live fork's patched output stands in for that tool's call.
  const overridden = fork.override ? { name: fork.override.tool, output: fork.override.output, isError: false } : null;
  const resultOf = (name: string, nth = 0): ToolResult | undefined =>
    (overridden && overridden.name === name && nth === 0 ? overridden : undefined) ??
    results.filter((result) => result.name === name)[nth];
  const call = (name: string, input: Record<string, unknown>, suffix = "") => ({
    id: `${prefix}${name}${suffix}`,
    name,
    input,
  });
  /** Calls the tools that haven't produced a result yet (a patched one never runs). */
  const callMissing = (text: string, calls: readonly { name: string; input: Record<string, unknown> }[]): Reply | null => {
    const missing = calls.filter((item) => !resultOf(item.name));
    return missing.length > 0 ? { text, toolCalls: missing.map((item) => call(item.name, item.input)) } : null;
  };
  const steered = (reply: string) =>
    fork.override || fork.steering
      ? [
          reply,
          "",
          `Live fork: ${[
            fork.override ? `used the patched ${fork.override.tool} output instead of calling it` : null,
            fork.steering ? `steering applied: “${fork.steering.replace(/[.!?]+$/, "")}”` : null,
          ]
            .filter(Boolean)
            .join("; ")}.`,
        ].join("\n")
      : reply;

  const scenario = SCENARIO_TAG.exec(message)?.[1] as ScenarioId | undefined;
  if (scenario && SCENARIOS.includes(scenario)) {
    return scenarioReply(scenario, { message, raw, resultOf, callMissing, call, steered, fork });
  }
  if (message.includes(DEBUGGER)) return debuggerReply(raw, { resultOf, call });
  return freeText(request, { message, resultOf, results, call });
}

interface ScriptTools {
  readonly message: string;
  readonly raw: string;
  readonly resultOf: (name: string, nth?: number) => ToolResult | undefined;
  readonly callMissing: (text: string, calls: readonly { name: string; input: Record<string, unknown> }[]) => Reply | null;
  readonly call: (name: string, input: Record<string, unknown>, suffix?: string) => { id: string; name: string; input: unknown };
  readonly steered: (reply: string) => string;
  readonly fork: ForkContext;
}

/** The four scenario buttons in the live session, each scripted to do what its prompt asks. */
function scenarioReply(scenario: ScenarioId, tools: ScriptTools): Reply {
  const { message, resultOf, callMissing, call, steered, fork } = tools;
  switch (scenario) {
    case "healthy-check": {
      const service = detectService(message);
      const pending = callMissing(`Checking telemetry and release health for ${service}.`, [
        { name: "fetch_service_telemetry", input: { service } },
        { name: "check_release_health", input: { service } },
      ]);
      if (pending) return pending;
      const telemetry = resultOf("fetch_service_telemetry")!;
      const health = resultOf("check_release_health")!;
      const failed = [telemetry, health].filter((result) => result.isError);
      if (failed.length > 0) {
        return steered(
          `Release check for ${service} is incomplete: ${failed.map((result) => `${result.name} failed (${errorText(result.output)})`).join("; ")}. Verdict: unknown.`,
        );
      }
      const t = asRecord(telemetry.output);
      const h = asRecord(health.output);
      const checks = (h.checks as { name: string; status: string; detail: string }[] | undefined) ?? [];
      const blockers = checks.filter((check) => check.status === "fail");
      const warnings = checks.filter((check) => check.status === "warn");
      return steered(
        [
          `**Release verdict for ${service} ${String(h.candidateVersion)}: ${String(h.verdict).toUpperCase()}.**`,
          "",
          `- Telemetry (fetch_service_telemetry): error rate ${percent(t.errorRate)}, p95 ${String(t.p95Ms)}ms, saturation ${percent(t.saturation)}, ${String(t.rps)} rps.`,
          ...blockers.map((check) => `- Blocker (check_release_health): ${check.name}: ${check.detail}.`),
          ...warnings.map((check) => `- Warning (check_release_health): ${check.name}: ${check.detail}.`),
          ...(blockers.length === 0 && warnings.length === 0 ? ["- check_release_health: every check passed."] : []),
        ].join("\n"),
      );
    }

    case "flaky-api": {
      const service = detectService(message);
      const pending = callMissing(`Querying error logs for ${service} with the flaky upstream switched on.`, [
        { name: "query_error_logs", input: { service, limit: 20, flaky: true } },
      ]);
      if (pending) return pending;
      const logs = resultOf("query_error_logs")!;
      if (logs.isError) {
        return [
          `**query_error_logs failed for ${service}.** ${errorText(logs.output)}`,
          "",
          "I have no log data for this run, so I won't guess at a cause.",
          "",
          // Step numbers count every call in the session, which this turn can't see; name the call.
          `**Fork the failed query_error_logs step** in Time Travel: open this turn's checkpoint, select that step, press F, and replace its output with a healthy response. The run continues from there.`,
        ].join("\n");
      }
      const output = asRecord(logs.output);
      const top = asRecord((output.topSignatures as unknown[] | undefined)?.[0]);
      return steered(
        `Error logs for ${service}: ${String(output.total ?? 0)} errors. Top signature: ${String(top.signature ?? "none")} (${String(top.count ?? 0)} events).`,
      );
    }

    case "context-bloat": {
      const direct = resultOf("fetch_service_telemetry");
      if (!direct) {
        return {
          text: "First the direct call: bloated telemetry for edge-gateway goes straight into the context window.",
          toolCalls: [call("fetch_service_telemetry", { service: "edge-gateway", bloated: true })],
        };
      }
      const program = resultOf("workflow");
      if (!program) {
        return {
          text: "Now the same kind of data through Code Mode: one program fetches every service, filters in the VM, and returns only the top 3.",
          toolCalls: [call("workflow", { js: topHotspotsProgram(3) })],
        };
      }
      if (program.isError) return `The Code Mode program failed: ${errorText(program.output)}`;
      const result = asRecord(asRecord(program.output).result);
      const hotspots = (result.hotspots as Record<string, unknown>[] | undefined) ?? [];
      const directBytes = JSON.stringify(direct.output ?? null).length;
      const programBytes = JSON.stringify(result).length;
      const keptInVm = Number(result.rawBytes ?? 0);
      return steered(
        [
          `**Top 3 hotspots by error rate:** ${hotspots.map((row) => `${String(row.service)} (${percent(row.errorRate)}, p95 ${String(row.p95Ms)}ms)`).join(", ")}.`,
          "",
          `- Direct call (step 0): fetch_service_telemetry for edge-gateway put ${kb(directBytes)} into context${direct.isError ? " (it failed)" : ""}.`,
          `- Code Mode (step 1): ${String(result.scanned)} services scanned; ${kb(keptInVm)} of raw telemetry and logs stayed in the QuickJS VM and only ${kb(programBytes)} came back.`,
          "",
          "Open the Tokens tab in Time Travel to see the context curve for both steps.",
        ].join("\n"),
      );
    }

    case "gated-patch": {
      const service = detectService(message);
      const pending = callMissing(`Pulling telemetry and error logs for ${service} before proposing a mitigation.`, [
        { name: "fetch_service_telemetry", input: { service } },
        { name: "query_error_logs", input: { service, limit: 20 } },
      ]);
      if (pending) return pending;
      const telemetry = resultOf("fetch_service_telemetry")!;
      const logs = resultOf("query_error_logs")!;
      if (telemetry.isError || logs.isError) {
        return steered(`I can't propose a mitigation for ${service} without evidence: ${[telemetry, logs].filter((r) => r.isError).map((r) => `${r.name} failed`).join(", ")}.`);
      }
      const t = asRecord(telemetry.output);
      const top = asRecord((asRecord(logs.output).topSignatures as unknown[] | undefined)?.[0]);
      const patch = resultOf("gated_patch");
      if (!patch) {
        const mitigation = detectMitigation((fork.steering ?? "").toLowerCase()) ?? "config_patch";
        const reason =
          `fetch_service_telemetry: error rate ${percent(t.errorRate)} (SLO 2%), p95 ${String(t.p95Ms)}ms, saturation ${percent(t.saturation)}. ` +
          `query_error_logs: top signature ${String(top.signature ?? "none")} (${String(top.count ?? 0)} events).`;
        return {
          text:
            `${service}: error rate ${percent(t.errorRate)} against a 2% SLO; the top error is ${String(top.signature ?? "unknown")}. ` +
            `The least risky fix is a ${mitigation}; it needs your approval before it runs.`,
          toolCalls: [call("gated_patch", { service, mitigation, reason: reason.slice(0, 500) })],
        };
      }
      return steered(patchReply(service, patch));
    }
  }
}

function patchReply(service: string, patch: ToolResult): string {
  const output = asRecord(patch.output);
  if (patch.isError) return `The mitigation for ${service} failed before it was applied.`;
  return output.applied === true
    ? `Mitigation ${String(output.patchId)} applied to ${service} after approval. ${String(output.verification ?? "")}`.trim()
    : `Mitigation ${String(output.patchId)} was not applied to ${service} (${String(output.decision)}). No changes were made.`;
}

/**
 * "Ask the debugger": the debugger subagent runs on a real model, so offline the script reads
 * the trace with the same `inspect_trace` tool and reports its findings in the debugger's format.
 */
function debuggerReply(
  raw: string,
  { resultOf, call }: Pick<ScriptTools, "resultOf" | "call">,
): Reply {
  const requested = /trace "([^"]+)"/.exec(raw)?.[1];
  const listing = requested ? undefined : resultOf(INSPECT);
  if (!requested && !listing) {
    return { text: "Listing recent traces to find the one to debug.", toolCalls: [call(INSPECT, {})] };
  }
  let sessionId = requested;
  if (!sessionId) {
    const traces = (asRecord(listing!.output).traces as Record<string, unknown>[] | undefined) ?? [];
    const pick = traces.find((trace) => trace.status === "failed") ?? traces.find((trace) => trace.topFinding) ?? traces[0];
    if (!pick) return "There are no traces to debug yet.";
    sessionId = String(pick.sessionId);
  }
  const nth = requested ? 0 : 1;
  const detail = resultOf(INSPECT, nth);
  if (!detail) {
    return {
      text: `Reading trace ${sessionId} with ${INSPECT}.`,
      toolCalls: [call(INSPECT, { sessionId }, nth === 0 ? "" : "-detail")],
    };
  }
  if (detail.isError) return `I couldn't read trace ${sessionId}: ${errorText(detail.output)}`;

  const summary = asRecord(detail.output);
  // When the debugger is asked from the session it debugs, its own inspect_trace calls are steps too.
  const steps = ((summary.steps as Record<string, unknown>[] | undefined) ?? []).filter(
    (step) => !String(step.tool).startsWith("time_travel__"),
  );
  const findings = (summary.findings as Record<string, unknown>[] | undefined) ?? [];
  const forks = (summary.forks as Record<string, unknown>[] | undefined) ?? [];
  const failed = steps.find((step) => step.status === "failed");
  const finding = findings[0];
  const suggested = asRecord(finding?.suggestedFork);

  const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
  const findingSteps = (finding?.stepIndexes as number[] | undefined) ?? [];
  const rootCause = finding
    ? `${findingSteps.length === 1 ? "Step" : "Steps"} ${findingSteps.join(", ")}: ${String(finding.message)}`
    : failed
      ? `Step ${String(failed.stepIndex)} (${String(failed.tool)}) failed: ${String(failed.result)}.`
      : "Nothing went wrong: no failed calls, retry loops, or context spikes.";
  const branch = suggested.branchStepIndex ?? failed?.stepIndex;
  const tool = suggested.overrideToolName ?? failed?.tool;
  const fix =
    branch === undefined
      ? `nothing needs fixing. To explore an alternative, fork at step ${String(steps.at(-1)?.stepIndex ?? 0)} with a steering message or another model.`
      : suggested.injectedSteering
        ? `fork at step ${String(branch)} with the steering “${String(suggested.injectedSteering)}”. Press F in Time Travel at step ${String(branch)} to set it up.`
        : `fork at step ${String(branch)} and replace the ${String(tool ?? "tool")} output with the response it should have returned. Press F in Time Travel at step ${String(branch)} to set it up.`;

  return [
    `**Run:** ${String(summary.sessionId)}, “${String(summary.title)}” (${String(summary.status)}, ${plural(steps.length, "step")}, ${String(summary.totalTokens)} tokens).`,
    "",
    `**Root cause:** ${rootCause}`,
    "",
    "**Evidence:**",
    ...steps
      .slice(0, 5)
      .map((step) => `- Step ${String(step.stepIndex)}: ${String(step.tool)} ${String(step.status)}${step.bytesInContext ? `, ${kb(Number(step.bytesInContext))} into context` : ""}.`),
    ...(steps.length === 0 ? ["- The run made no tool calls."] : []),
    "",
    `**Fix to try:** ${fix}`,
    "",
    `**Verification:** ${
      forks.length > 0
        ? `${plural(forks.length, "fork")} so far (${forks.map((item) => `${String(item.title)}: ${String(item.status)}`).join("; ")}); compare them in the Diff tab.`
        : "no forks yet; run the fork above, then compare it in the Diff tab."
    }`,
    "",
    `_Offline demo: the scripted model ran ${INSPECT} itself. With a real model (an AI Gateway or Anthropic API key), the ${DEBUGGER} subagent does this analysis._`,
  ].join("\n");
}

/** Keyword routing for typed messages and the eval suite. */
function freeText(
  request: MockModelRequest,
  {
    message,
    resultOf,
    results,
    call,
  }: Pick<ScriptTools, "message" | "resultOf" | "call"> & { readonly results: readonly ToolResult[] },
): Reply {
  const intent = detectIntent(message);
  const service = detectService(message);
  const flaky = /\bflaky\b/.test(message);
  const bloated = /\bbloat(ed)?\b/.test(message);
  const modes = { ...(flaky ? { flaky: true } : {}), ...(bloated ? { bloated: true } : {}) };

  switch (intent) {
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
          toolCalls: [call("workflow", { js: fleetProgram({ bloatedLogs: bloated }) })],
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
        const mitigation = detectMitigation(message) ?? "config_patch";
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
      return patchReply(service, patch);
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
