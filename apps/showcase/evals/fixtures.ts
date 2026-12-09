import type { ToolStub } from "eve/evals";
import type { ErrorLogResult, ServiceTelemetry } from "../agent/lib/scenario-data";

/** A telemetry payload the real fixtures never produce, so the reply provably used the stub. */
export const STUB_TELEMETRY = {
  service: "checkout-api",
  owner: "team-commerce",
  windowMinutes: 60,
  capturedAt: "2026-12-08T14:00:00.000Z",
  deployedVersion: "2026.12.07-3",
  p50Ms: 210,
  p95Ms: 987,
  p99Ms: 1650,
  errorRate: 0.123,
  rps: 1700,
  saturation: 0.88,
  healthy: false,
  alerts: ["error rate 12.3% above 2% SLO"],
  series: [],
} satisfies ServiceTelemetry;

export const STUB_SIGNATURE = "StubbedDeadlock: inventory reservation lock held for 30s";

export const STUB_LOGS = {
  service: "checkout-api",
  query: null,
  total: 4321,
  returned: 0,
  truncated: true,
  topSignatures: [
    {
      signature: STUB_SIGNATURE,
      count: 4321,
      firstSeen: "2026-12-08T13:05:00.000Z",
      lastSeen: "2026-12-08T14:00:00.000Z",
      sampleTraceId: "00000000deadbeef",
    },
  ],
  entries: [],
} satisfies ErrorLogResult;

export const triageStubs = [
  {
    id: "telemetry",
    tool: "fetch_service_telemetry",
    match: { service: { const: "checkout-api" } },
    outcome: { response: STUB_TELEMETRY },
  },
  {
    id: "logs",
    tool: "query_error_logs",
    match: { service: { const: "checkout-api" } },
    outcome: { response: STUB_LOGS },
  },
] satisfies readonly ToolStub[];

export const failingLogStubs = [
  {
    id: "logs-timeout",
    tool: "query_error_logs",
    outcome: { throw: { name: "TimeoutError", message: "log-search timed out after 2500ms" } },
  },
] satisfies readonly ToolStub[];
