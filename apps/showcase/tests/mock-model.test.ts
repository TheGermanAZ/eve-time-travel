import type { MockModelRequest, MockModelResponse } from "eve/evals";
import { describe, expect, it } from "vitest";
import { forkContextOf, respond } from "../agent/lib/mock-model";
import {
  buildErrorLogs,
  buildReleaseHealth,
  buildTelemetry,
  failFlaky,
  isServiceName,
  type ServiceName,
} from "../agent/lib/scenario-data";
import { SCENARIOS } from "../app/_lib/scenarios";

interface Call {
  readonly name: string;
  readonly input: Record<string, unknown>;
}
type Executor = (call: Call) => unknown;

const service = (input: Record<string, unknown>): ServiceName => {
  const name = String(input.service);
  if (!isServiceName(name)) throw new Error(`unknown service ${name}`);
  return name;
};

/** Runs the scenario tools on the real fixtures; `gated_patch` and `workflow` come from `extra`. */
function fixtureTools(extra: Record<string, Executor> = {}): Executor {
  return (call) => {
    const custom = extra[call.name];
    if (custom) return custom(call);
    const { input } = call;
    switch (call.name) {
      case "fetch_service_telemetry":
        if (input.flaky) failFlaky("telemetry-gateway", service(input));
        return buildTelemetry(service(input), 60, input.bloated === true);
      case "query_error_logs":
        if (input.flaky) failFlaky("log-search", service(input));
        return buildErrorLogs(service(input), Number(input.limit ?? 20), undefined, input.bloated === true);
      case "check_release_health":
        return buildReleaseHealth(service(input), undefined, false);
      default:
        throw new Error(`no executor for ${call.name}`);
    }
  };
}

const prompt = (id: string) => SCENARIOS.find((scenario) => scenario.id === id)!.prompt;

/** Drives the mock like eve does: run each requested tool, feed the results back, until it replies. */
function drive(message: string, execute: Executor, contextMessages: readonly string[] = []) {
  const toolResults: { id: string; name: string; output: unknown; isError: boolean }[] = [];
  const steps: Call[][] = [];
  const narration: string[] = [];
  for (let model = 0; model < 8; model += 1) {
    const request: MockModelRequest = {
      messages: [
        ...contextMessages.map((text) => ({ role: "system" as const, text })),
        { role: "user", text: message },
      ],
      userMessages: [message],
      lastUserMessage: message,
      userMessageCount: 1,
      tools: [],
      toolResults,
    };
    const reply = respond(request);
    if (typeof reply === "string") return { steps, narration, reply, toolResults };
    const { text, toolCalls = [] } = reply as MockModelResponse;
    if (text) narration.push(text);
    if (toolCalls.length === 0) return { steps, narration, reply: text ?? "", toolResults };
    steps.push(toolCalls.map((item) => ({ name: item.name, input: (item.input ?? {}) as Record<string, unknown> })));
    for (const item of toolCalls) {
      const call = { name: item.name, input: (item.input ?? {}) as Record<string, unknown> };
      try {
        toolResults.push({ id: item.id!, name: item.name, output: execute(call), isError: false });
      } catch (error) {
        toolResults.push({ id: item.id!, name: item.name, output: { message: String(error) }, isError: true });
      }
    }
  }
  throw new Error("the mock never replied");
}

const names = (steps: readonly Call[][]) => steps.map((step) => step.map((call) => call.name));

const appliedPatch = (decision: "approved" | "rejected") => (call: Call) => ({
  patchId: "patch_test",
  service: call.input.service,
  mitigation: call.input.mitigation,
  applied: decision === "approved",
  decision,
  ...(decision === "approved" ? { verification: "3 steps applied for patch_test; monitoring for 10 minutes." } : {}),
});

describe("showcase mock model: the scenario buttons", () => {
  it("healthy check calls telemetry and release health, then gives the verdict with its numbers", () => {
    const run = drive(prompt("healthy-check"), fixtureTools());
    expect(names(run.steps)).toEqual([["fetch_service_telemetry", "check_release_health"]]);
    expect(run.steps[0]!.every((call) => call.input.service === "checkout-api")).toBe(true);
    const health = buildReleaseHealth("checkout-api", undefined, false);
    expect(run.reply).toContain(`Release verdict for checkout-api ${health.candidateVersion}: ${health.verdict.toUpperCase()}`);
    expect(run.reply).toMatch(/error rate \d+(\.\d)?%, p95 \d+ms/);
  });

  it("flaky API calls query_error_logs with flaky: true, reports the 503, and names the step to fork", () => {
    const run = drive(prompt("flaky-api"), fixtureTools());
    expect(run.steps).toEqual([[{ name: "query_error_logs", input: { service: "payments-worker", limit: 20, flaky: true } }]]);
    expect(run.toolResults[0]!.isError).toBe(true);
    expect(run.reply).toContain("query_error_logs failed for payments-worker");
    expect(run.reply).toContain("503");
    expect(run.reply).toContain("Fork the failed query_error_logs step");
  });

  it("context bloat makes the direct bloated call, then one Code Mode program for the top 3", () => {
    let program = "";
    const run = drive(
      prompt("context-bloat"),
      fixtureTools({
        workflow: (call) => {
          program = String(call.input.js);
          return {
            result: {
              scanned: 5,
              rawBytes: 5_000_000,
              hotspots: [
                { service: "checkout-api", errorRate: 0.074, p95Ms: 900 },
                { service: "payments-worker", errorRate: 0.031, p95Ms: 700 },
                { service: "edge-gateway", errorRate: 0.01, p95Ms: 300 },
              ],
            },
          };
        },
      }),
    );
    expect(names(run.steps)).toEqual([["fetch_service_telemetry"], ["workflow"]]);
    expect(run.steps[0]![0]!.input).toEqual({ service: "edge-gateway", bloated: true });
    expect(program).toContain("tools.fetch_service_telemetry({ service })");
    expect(program).toContain("tools.query_error_logs({ service, limit: 50, bloated: true })");
    expect(program).toContain(".slice(0, 3)");
    expect(run.reply).toContain("Top 3 hotspots by error rate:** checkout-api (7.4%");
    expect(run.reply).toMatch(/Direct call \(step 0\): .* put \d+(\.\d)? (KB|MB) into context/);
    expect(run.reply).toContain("4.8 MB of raw telemetry and logs stayed in the QuickJS VM");
  });

  it.each([
    ["approved", "applied to checkout-api after approval"],
    ["rejected", "was not applied to checkout-api (rejected)"],
  ] as const)("gated patch gathers evidence, asks through gated_patch, and reports the %s outcome", (decision, expected) => {
    const run = drive(prompt("gated-patch"), fixtureTools({ gated_patch: appliedPatch(decision) }));
    expect(names(run.steps)).toEqual([["fetch_service_telemetry", "query_error_logs"], ["gated_patch"]]);
    const patch = run.steps[1]![0]!.input;
    expect(patch).toMatchObject({ service: "checkout-api", mitigation: "config_patch" });
    expect(String(patch.reason)).toMatch(/^fetch_service_telemetry: error rate .*query_error_logs: top signature /);
    expect(String(patch.reason).length).toBeLessThanOrEqual(500);
    expect(run.reply).toContain(expected);
  });
});

const forkContext = (override?: { tool: string; output: unknown }, steering?: string) => [
  [
    "You are re-running a previous session (session_parent) from step 0.",
    "No earlier tool calls are replayed.",
  ].join("\n"),
  ...(override ? [`Use this result for ${override.tool} instead of calling it again:\n${JSON.stringify(override.output, null, 2)}`] : []),
  ...(steering ? [`Guidance for this run: ${steering}`] : []),
];

describe("showcase mock model: live forks", () => {
  it("parses the override and steering a live fork sends", () => {
    const messages = forkContext({ tool: "query_error_logs", output: { total: 3 } }, "Be brief.").map((text) => ({
      role: "user" as const,
      text,
    }));
    expect(forkContextOf(messages)).toEqual({ override: { tool: "query_error_logs", output: { total: 3 } }, steering: "Be brief." });
    expect(forkContextOf([{ role: "user", text: "Use this result for x instead of calling it again:\n{}" }])).toEqual({});
  });

  it("reads an override that the prompt follows in the same message, and skips a truncated one", () => {
    const [intro, override] = forkContext({ tool: "query_error_logs", output: { total: 3, note: "a } in a string" } });
    const joined = [{ role: "user" as const, text: `${intro}\n\n${override}\n\n${prompt("flaky-api")}` }];
    expect(forkContextOf(joined)).toEqual({ override: { tool: "query_error_logs", output: { total: 3, note: "a } in a string" } } });
    const truncated = [{ role: "user" as const, text: `${intro}\n\n${override!.slice(0, -3)}…` }];
    expect(forkContextOf(truncated)).toEqual({});
  });

  it("uses a patched tool output instead of calling the tool, and acknowledges the steering", () => {
    const patched = { service: "payments-worker", total: 42, topSignatures: [{ signature: "PoolExhausted", count: 30 }] };
    const run = drive(
      prompt("flaky-api"),
      fixtureTools(),
      forkContext({ tool: "query_error_logs", output: patched }, "Summarize the top signature."),
    );
    expect(run.steps).toEqual([]);
    expect(run.reply).toContain("Error logs for payments-worker: 42 errors. Top signature: PoolExhausted (30 events).");
    expect(run.reply).toContain("used the patched query_error_logs output");
    expect(run.reply).toContain("steering applied: “Summarize the top signature”.");
  });

  it("lets steering pick the gated patch's mitigation", () => {
    const run = drive(
      prompt("gated-patch"),
      fixtureTools({ gated_patch: appliedPatch("approved") }),
      forkContext(undefined, "Prefer a rollback over a config change."),
    );
    expect(run.steps[1]![0]!.input.mitigation).toBe("rollback");
  });
});

describe("showcase mock model: ask the debugger", () => {
  const summary = {
    sessionId: "session_flaky",
    title: "Flaky run",
    status: "completed",
    totalTokens: 2068,
    steps: [{ stepIndex: 0, tool: "query_error_logs", status: "failed", bytesInContext: 1200, result: "503" }],
    findings: [
      {
        kind: "tool-error",
        severity: "high",
        stepIndexes: [0],
        message: "query_error_logs failed at step 0: 503.",
        suggestedFork: { branchStepIndex: 0, overrideToolName: "query_error_logs" },
      },
    ],
    forks: [],
  };

  it("reads the named trace with inspect_trace and reports root cause and the fork to try", () => {
    const message =
      'Use the time_travel__debugger subagent to analyze trace "session_flaky" ("Flaky run"). Name the exact step worth forking.';
    const run = drive(message, (call) => {
      expect(call).toEqual({ name: "time_travel__inspect_trace", input: { sessionId: "session_flaky" } });
      return summary;
    });
    expect(names(run.steps)).toEqual([["time_travel__inspect_trace"]]);
    expect(run.reply).toContain("**Root cause:** Step 0: query_error_logs failed at step 0: 503.");
    expect(run.reply).toContain("fork at step 0 and replace the query_error_logs output");
    expect(run.reply).toContain("1 step, 2068 tokens");
  });

  it("says nothing needs fixing for a clean run, ignoring its own inspect_trace steps", () => {
    const clean = {
      ...summary,
      status: "running",
      findings: [],
      steps: [
        { stepIndex: 0, tool: "fetch_service_telemetry", status: "completed", bytesInContext: 900 },
        { stepIndex: 1, tool: "time_travel__inspect_trace", status: "running" },
      ],
    };
    const run = drive('Use the time_travel__debugger subagent to analyze trace "session_flaky".', () => clean);
    expect(run.reply).toContain("**Root cause:** Nothing went wrong");
    expect(run.reply).toContain("nothing needs fixing");
    expect(run.reply).toContain("1 step,");
    expect(run.reply).not.toContain("Step 1: time_travel__inspect_trace");
  });

  it("without a trace id, lists traces and debugs the failed one", () => {
    const run = drive("Ask time_travel__debugger what went wrong lately.", (call) =>
      call.input.sessionId
        ? summary
        : { traces: [{ sessionId: "session_ok", status: "completed" }, { sessionId: "session_flaky", status: "failed" }] },
    );
    expect(run.steps.map((step) => step[0]!.input)).toEqual([{}, { sessionId: "session_flaky" }]);
    expect(run.reply).toContain("**Run:** session_flaky");
  });
});

describe("showcase mock model: typed messages", () => {
  it("reads tool names written with underscores", () => {
    const run = drive("call query_error_logs for edge-gateway", fixtureTools());
    expect(names(run.steps)).toEqual([["fetch_service_telemetry", "query_error_logs"]]);
    expect(run.reply).toContain("Triage summary for edge-gateway");
  });
});
