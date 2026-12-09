/**
 * Typed triage and release-readiness tools backed by the deterministic scenario fixtures.
 *
 * Each tool accepts `flaky: true` (throws a realistic upstream 503) and `bloated: true` (returns
 * an oversized payload that spikes the context window). Those flags let a demo user produce a
 * failing or context-heavy trace on purpose, then counterfactually fork it in Time Travel.
 *
 * eve names tools by file path, so each tool is re-exported from its own file in `agent/tools/`.
 */
import { defineTool } from "eve/tools";
import { z } from "zod";
import {
  SERVICES,
  buildErrorLogs,
  buildReleaseHealth,
  buildTelemetry,
  failFlaky,
} from "./scenario-data";

const service = z
  .enum(SERVICES)
  .describe(`Service to inspect. One of: ${SERVICES.join(", ")}.`);

const failureModes = {
  flaky: z
    .boolean()
    .optional()
    .describe("Demo only: simulate a flaky upstream that fails with a 503. Omit in normal use."),
  bloated: z
    .boolean()
    .optional()
    .describe("Demo only: return an oversized raw payload to spike context. Omit in normal use."),
};

const telemetryPoint = z.object({
  at: z.string(),
  endpoint: z.string(),
  p95Ms: z.number(),
  errorRate: z.number(),
  rps: z.number(),
});

export const fetchServiceTelemetry = defineTool({
  description:
    "Fetch golden-signal telemetry (latency percentiles, error rate, throughput, saturation, " +
    "active alerts, and a short trend) for one service.",
  inputSchema: z.object({
    service,
    windowMinutes: z.number().int().min(5).max(1440).default(60),
    ...failureModes,
  }),
  outputSchema: z.object({
    service: z.string(),
    owner: z.string(),
    windowMinutes: z.number(),
    capturedAt: z.string(),
    deployedVersion: z.string(),
    p50Ms: z.number(),
    p95Ms: z.number(),
    p99Ms: z.number(),
    errorRate: z.number(),
    rps: z.number(),
    saturation: z.number(),
    healthy: z.boolean(),
    alerts: z.array(z.string()),
    series: z.array(telemetryPoint),
  }),
  label: { start: ({ service }) => `Fetching telemetry for ${service}` },
  async execute({ service, windowMinutes, flaky, bloated }) {
    if (flaky) failFlaky("telemetry-gateway", service);
    return buildTelemetry(service, windowMinutes, bloated === true);
  },
});

export const queryErrorLogs = defineTool({
  description:
    "Query recent error and warning logs for one service. Returns grouped error signatures " +
    "with counts plus a bounded sample of raw entries.",
  inputSchema: z.object({
    service,
    query: z.string().min(1).max(200).optional().describe("Case-insensitive signature filter."),
    limit: z.number().int().min(1).max(50).default(20),
    ...failureModes,
  }),
  outputSchema: z.object({
    service: z.string(),
    query: z.string().nullable(),
    total: z.number(),
    returned: z.number(),
    truncated: z.boolean(),
    topSignatures: z.array(
      z.object({
        signature: z.string(),
        count: z.number(),
        firstSeen: z.string(),
        lastSeen: z.string(),
        sampleTraceId: z.string(),
      }),
    ),
    entries: z.array(
      z.object({
        at: z.string(),
        level: z.enum(["error", "warn"]),
        endpoint: z.string(),
        message: z.string(),
        traceId: z.string(),
        stack: z.string().optional(),
      }),
    ),
  }),
  label: { start: ({ service }) => `Querying error logs for ${service}` },
  async execute({ service, query, limit, flaky, bloated }) {
    if (flaky) failFlaky("log-search", service);
    return buildErrorLogs(service, limit, query, bloated === true);
  },
});

export const checkReleaseHealth = defineTool({
  description:
    "Evaluate release readiness for a service's candidate build: canary error rate, saturation " +
    "headroom, migrations, and error budget. Returns a go / hold / rollback verdict.",
  inputSchema: z.object({
    service,
    candidateVersion: z.string().min(1).max(64).optional(),
    ...failureModes,
  }),
  outputSchema: z.object({
    service: z.string(),
    currentVersion: z.string(),
    candidateVersion: z.string(),
    verdict: z.enum(["go", "hold", "rollback"]),
    checks: z.array(
      z.object({
        name: z.string(),
        status: z.enum(["pass", "warn", "fail"]),
        detail: z.string(),
      }),
    ),
    blockers: z.array(z.string()),
    evaluatedAt: z.string(),
    canary: z
      .object({ samples: z.array(z.object({ at: z.string(), errorRate: z.number() })) })
      .optional(),
  }),
  label: { start: ({ service }) => `Checking release health for ${service}` },
  async execute({ service, candidateVersion, flaky, bloated }) {
    if (flaky) failFlaky("release-controller", service);
    return buildReleaseHealth(service, candidateVersion, bloated === true);
  },
});
