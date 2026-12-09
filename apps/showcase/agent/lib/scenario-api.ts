/**
 * Typed triage and release-readiness tools backed by the deterministic scenario fixtures.
 *
 * Each tool accepts `flaky: true` (throws a realistic upstream 503) and `bloated: true` (returns
 * an oversized payload that spikes the context window). Those flags let a demo user produce a
 * failing or context-heavy trace on purpose, then counterfactually fork it in Time Travel.
 *
 * eve names tools by file path, so each tool is re-exported from its own file in `agent/tools/`.
 */
import { Effect, Schema } from "effect";
import { defineTool } from "eve/tools";
import { toEveSchema } from "./effect-schema";
import {
  SERVICES,
  buildErrorLogs,
  buildReleaseHealth,
  buildTelemetry,
  failFlaky,
} from "./scenario-data";

const Service = Schema.Literals(SERVICES).annotate({
  description: `Service to inspect. One of: ${SERVICES.join(", ")}.`,
});

/** Integer input with an inclusive range and a decoding default the model may omit. */
const boundedInt = (minimum: number, maximum: number, fallback: number) =>
  Schema.Int.check(Schema.isBetween({ minimum, maximum }))
    .annotate({ default: fallback })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(fallback)));

const failureModes = {
  flaky: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "Demo only: simulate a flaky upstream that fails with a 503. Omit in normal use.",
    }),
  ),
  bloated: Schema.optionalKey(
    Schema.Boolean.annotate({
      description: "Demo only: return an oversized raw payload to spike context. Omit in normal use.",
    }),
  ),
};

const TelemetryPoint = Schema.Struct({
  at: Schema.String,
  endpoint: Schema.String,
  p95Ms: Schema.Finite,
  errorRate: Schema.Finite,
  rps: Schema.Finite,
});

export const ServiceTelemetrySchema = Schema.Struct({
  service: Schema.String,
  owner: Schema.String,
  windowMinutes: Schema.Finite,
  capturedAt: Schema.String,
  deployedVersion: Schema.String,
  p50Ms: Schema.Finite,
  p95Ms: Schema.Finite,
  p99Ms: Schema.Finite,
  errorRate: Schema.Finite,
  rps: Schema.Finite,
  saturation: Schema.Finite,
  healthy: Schema.Boolean,
  alerts: Schema.Array(Schema.String),
  series: Schema.Array(TelemetryPoint),
});

export const fetchServiceTelemetry = defineTool({
  description:
    "Fetch golden-signal telemetry (latency percentiles, error rate, throughput, saturation, " +
    "active alerts, and a short trend) for one service.",
  inputSchema: toEveSchema(
    Schema.Struct({
      service: Service,
      windowMinutes: boundedInt(5, 1440, 60),
      ...failureModes,
    }),
  ),
  outputSchema: toEveSchema(ServiceTelemetrySchema),
  label: { start: ({ service }) => `Fetching telemetry for ${service}` },
  async execute({ service, windowMinutes, flaky, bloated }) {
    if (flaky) failFlaky("telemetry-gateway", service);
    return buildTelemetry(service, windowMinutes, bloated === true);
  },
});

export const ErrorLogResultSchema = Schema.Struct({
  service: Schema.String,
  query: Schema.NullOr(Schema.String),
  total: Schema.Finite,
  returned: Schema.Finite,
  truncated: Schema.Boolean,
  topSignatures: Schema.Array(
    Schema.Struct({
      signature: Schema.String,
      count: Schema.Finite,
      firstSeen: Schema.String,
      lastSeen: Schema.String,
      sampleTraceId: Schema.String,
    }),
  ),
  entries: Schema.Array(
    Schema.Struct({
      at: Schema.String,
      level: Schema.Literals(["error", "warn"]),
      endpoint: Schema.String,
      message: Schema.String,
      traceId: Schema.String,
      stack: Schema.optionalKey(Schema.String),
    }),
  ),
});

export const queryErrorLogs = defineTool({
  description:
    "Query recent error and warning logs for one service. Returns grouped error signatures " +
    "with counts plus a bounded sample of raw entries.",
  inputSchema: toEveSchema(
    Schema.Struct({
      service: Service,
      query: Schema.optionalKey(
        Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(200)).annotate({
          description: "Case-insensitive signature filter.",
        }),
      ),
      limit: boundedInt(1, 50, 20),
      ...failureModes,
    }),
  ),
  outputSchema: toEveSchema(ErrorLogResultSchema),
  label: { start: ({ service }) => `Querying error logs for ${service}` },
  async execute({ service, query, limit, flaky, bloated }) {
    if (flaky) failFlaky("log-search", service);
    return buildErrorLogs(service, limit, query, bloated === true);
  },
});

export const ReleaseHealthSchema = Schema.Struct({
  service: Schema.String,
  currentVersion: Schema.String,
  candidateVersion: Schema.String,
  verdict: Schema.Literals(["go", "hold", "rollback"]),
  checks: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      status: Schema.Literals(["pass", "warn", "fail"]),
      detail: Schema.String,
    }),
  ),
  blockers: Schema.Array(Schema.String),
  evaluatedAt: Schema.String,
  canary: Schema.optionalKey(
    Schema.Struct({ samples: Schema.Array(Schema.Struct({ at: Schema.String, errorRate: Schema.Finite })) }),
  ),
});

export const checkReleaseHealth = defineTool({
  description:
    "Evaluate release readiness for a service's candidate build: canary error rate, saturation " +
    "headroom, migrations, and error budget. Returns a go / hold / rollback verdict.",
  inputSchema: toEveSchema(
    Schema.Struct({
      service: Service,
      candidateVersion: Schema.optionalKey(Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64))),
      ...failureModes,
    }),
  ),
  outputSchema: toEveSchema(ReleaseHealthSchema),
  label: { start: ({ service }) => `Checking release health for ${service}` },
  async execute({ service, candidateVersion, flaky, bloated }) {
    if (flaky) failFlaky("release-controller", service);
    return buildReleaseHealth(service, candidateVersion, bloated === true);
  },
});
