/**
 * Deterministic fixtures for the showcase's triage and release-readiness tools.
 *
 * Every value derives from a seeded PRNG keyed by service and tool, with a fixed clock, so two
 * runs of the same request produce byte-identical tool output. That keeps `eve eval` offline and
 * repeatable, and lets a Time Travel fork diff against its parent without timestamp noise.
 */

import { Data } from "effect";

export const SCENARIO_CLOCK = "2026-12-08T14:00:00.000Z";

export const SERVICES = [
  "checkout-api",
  "payments-worker",
  "edge-gateway",
  "search-indexer",
  "notifications",
] as const;

export type ServiceName = (typeof SERVICES)[number];

interface ServiceProfile {
  readonly owner: string;
  readonly version: string;
  readonly candidate: string;
  readonly baseLatencyMs: number;
  readonly errorRate: number;
  readonly rps: number;
  readonly saturation: number;
  readonly signatures: readonly string[];
  readonly endpoints: readonly string[];
}

const PROFILES: Record<ServiceName, ServiceProfile> = {
  "checkout-api": {
    owner: "team-commerce",
    version: "2026.12.07-3",
    candidate: "2026.12.08-rc1",
    baseLatencyMs: 182,
    errorRate: 0.074,
    rps: 1840,
    saturation: 0.81,
    signatures: [
      "PaymentAuthorizationTimeout: payments-worker did not answer within 2500ms",
      "CartLockContention: optimistic lock retry budget exhausted",
      "SchemaMismatch: field `promo_code_v2` missing in order payload",
    ],
    endpoints: ["POST /v2/checkout", "POST /v2/cart/lock", "GET /v2/order/:id"],
  },
  "payments-worker": {
    owner: "team-payments",
    version: "2026.12.05-1",
    candidate: "2026.12.08-rc2",
    baseLatencyMs: 96,
    errorRate: 0.031,
    rps: 920,
    saturation: 0.93,
    signatures: [
      "ConnectionPoolExhausted: pg pool max=40 reached",
      "IdempotencyKeyConflict: duplicate authorization attempt",
    ],
    endpoints: ["queue:authorize", "queue:capture", "queue:refund"],
  },
  "edge-gateway": {
    owner: "team-platform",
    version: "2026.12.01-7",
    candidate: "2026.12.08-rc1",
    baseLatencyMs: 24,
    errorRate: 0.004,
    rps: 12400,
    saturation: 0.42,
    signatures: ["UpstreamReset: connection reset by peer (checkout-api)"],
    endpoints: ["GET /*", "POST /*"],
  },
  "search-indexer": {
    owner: "team-discovery",
    version: "2026.12.06-2",
    candidate: "2026.12.08-rc1",
    baseLatencyMs: 310,
    errorRate: 0.012,
    rps: 210,
    saturation: 0.58,
    signatures: ["ShardRebalanceInProgress: write rejected, retrying"],
    endpoints: ["queue:index", "queue:reindex"],
  },
  notifications: {
    owner: "team-growth",
    version: "2026.12.04-4",
    candidate: "2026.12.08-rc3",
    baseLatencyMs: 64,
    errorRate: 0.002,
    rps: 430,
    saturation: 0.27,
    signatures: ["ProviderRateLimited: email provider returned 429"],
    endpoints: ["queue:email", "queue:push"],
  },
};

/** Failure-mode flags shared by every scenario tool. */
export interface FailureModes {
  /** Throw a realistic upstream failure instead of answering. */
  readonly flaky?: boolean;
  /** Return a deliberately oversized payload to spike the model's context window. */
  readonly bloated?: boolean;
}

/**
 * The flaky-mode upstream failure. A tagged error: its `name` is the tag, so traces and
 * generated evals still record it as `UpstreamUnavailableError: <message>`.
 */
export class UpstreamUnavailableError extends Data.TaggedError("UpstreamUnavailableError")<{
  readonly source: string;
  readonly service: string;
}> {
  override get message(): string {
    return (
      `${this.source} returned 503 Service Unavailable for ${this.service} after 2500ms ` +
      `(flaky mode). The upstream is degraded; retry without flaky: true, ` +
      `or fork this step in Time Travel and override the tool output.`
    );
  }
}

/** Throws the deterministic flaky-mode failure for `source`. */
export function failFlaky(source: string, service: string): never {
  throw new UpstreamUnavailableError({ source, service });
}

export function isServiceName(value: string): value is ServiceName {
  return (SERVICES as readonly string[]).includes(value);
}

export function profileOf(service: ServiceName): ServiceProfile {
  return PROFILES[service];
}

// --- Deterministic randomness -------------------------------------------------------------

function hashSeed(text: string): number {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Mulberry32: small, fast, and identical on every platform. */
function seeded(seedText: string): () => number {
  let state = hashSeed(seedText);
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function minutesBefore(minutes: number): string {
  return new Date(Date.parse(SCENARIO_CLOCK) - minutes * 60_000).toISOString();
}

function traceId(random: () => number): string {
  let id = "";
  for (let index = 0; index < 16; index += 1) {
    id += Math.floor(random() * 16).toString(16);
  }
  return id;
}

// --- Telemetry ----------------------------------------------------------------------------

export interface TelemetryPoint {
  readonly at: string;
  readonly endpoint: string;
  readonly p95Ms: number;
  readonly errorRate: number;
  readonly rps: number;
}

export interface ServiceTelemetry {
  readonly service: ServiceName;
  readonly owner: string;
  readonly windowMinutes: number;
  readonly capturedAt: string;
  readonly deployedVersion: string;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly p99Ms: number;
  readonly errorRate: number;
  readonly rps: number;
  readonly saturation: number;
  readonly healthy: boolean;
  readonly alerts: string[];
  readonly series: TelemetryPoint[];
}

export function buildTelemetry(
  service: ServiceName,
  windowMinutes: number,
  bloated: boolean,
): ServiceTelemetry {
  const profile = PROFILES[service];
  const random = seeded(`telemetry:${service}:${windowMinutes}`);
  const p50Ms = Math.round(profile.baseLatencyMs * (0.92 + random() * 0.1));
  const p95Ms = Math.round(p50Ms * (2.4 + random() * 0.4) * (1 + profile.saturation / 2));
  const p99Ms = Math.round(p95Ms * (1.6 + random() * 0.3));
  const alerts: string[] = [];
  if (profile.errorRate > 0.02) alerts.push(`error rate ${pct(profile.errorRate)} above 2% SLO`);
  if (profile.saturation > 0.8) alerts.push(`saturation ${pct(profile.saturation)} above 80%`);
  if (p95Ms > 600) alerts.push(`p95 latency ${p95Ms}ms above 600ms SLO`);

  // Normal mode returns a compact 6-point trend. Bloated mode returns one point per minute per
  // endpoint across a 24h window: thousands of rows that flood the context when called directly.
  const points = bloated ? 24 * 60 : 6;
  const step = bloated ? 1 : Math.max(1, Math.floor(windowMinutes / 6));
  const endpoints = bloated ? profile.endpoints : profile.endpoints.slice(0, 1);
  const series: TelemetryPoint[] = [];
  for (let index = points - 1; index >= 0; index -= 1) {
    for (const endpoint of endpoints) {
      series.push({
        at: minutesBefore(index * step),
        endpoint,
        p95Ms: Math.round(p95Ms * (0.85 + random() * 0.3)),
        errorRate: round(profile.errorRate * (0.6 + random() * 0.8), 4),
        rps: Math.round(profile.rps * (0.8 + random() * 0.4)),
      });
    }
  }

  return {
    service,
    owner: profile.owner,
    windowMinutes,
    capturedAt: SCENARIO_CLOCK,
    deployedVersion: profile.version,
    p50Ms,
    p95Ms,
    p99Ms,
    errorRate: profile.errorRate,
    rps: profile.rps,
    saturation: profile.saturation,
    healthy: alerts.length === 0,
    alerts,
    series,
  };
}

// --- Error logs ---------------------------------------------------------------------------

export interface ErrorSignature {
  readonly signature: string;
  readonly count: number;
  readonly firstSeen: string;
  readonly lastSeen: string;
  readonly sampleTraceId: string;
}

export interface LogEntry {
  readonly at: string;
  readonly level: "error" | "warn";
  readonly endpoint: string;
  readonly message: string;
  readonly traceId: string;
  readonly stack?: string;
}

export interface ErrorLogResult {
  readonly service: ServiceName;
  readonly query: string | null;
  readonly total: number;
  readonly returned: number;
  readonly truncated: boolean;
  readonly topSignatures: ErrorSignature[];
  readonly entries: LogEntry[];
}

const STACK_FRAMES = [
  "at authorizePayment (src/payments/client.ts:214:11)",
  "at async CheckoutService.submit (src/checkout/service.ts:88:20)",
  "at async withRetry (src/lib/retry.ts:41:14)",
  "at async handler (src/routes/checkout.ts:57:5)",
  "at async Server.dispatch (node_modules/@acme/http/dist/server.js:402:7)",
];

export function buildErrorLogs(
  service: ServiceName,
  limit: number,
  query: string | undefined,
  bloated: boolean,
): ErrorLogResult {
  const profile = PROFILES[service];
  const random = seeded(`logs:${service}:${query ?? ""}`);
  const total = Math.round(profile.errorRate * profile.rps * 60 * 6);
  const signatures = profile.signatures.filter(
    (signature) => query === undefined || signature.toLowerCase().includes(query.toLowerCase()),
  );
  const weights = signatures.map((_, index) => 1 / (index + 1));
  const weightSum = weights.reduce((sum, weight) => sum + weight, 0) || 1;

  const topSignatures = signatures.map((signature, index) => ({
    signature,
    count: Math.round((total * (weights[index] ?? 0)) / weightSum),
    firstSeen: minutesBefore(55 - index * 7),
    lastSeen: minutesBefore(index),
    sampleTraceId: traceId(random),
  }));

  // Bloated mode ignores `limit` and attaches full stack traces to thousands of entries.
  const count = bloated ? 2400 : Math.min(limit, total, 50);
  const entries: LogEntry[] = [];
  for (let index = 0; index < count && signatures.length > 0; index += 1) {
    const signature = signatures[Math.floor(random() * signatures.length)] ?? signatures[0]!;
    entries.push({
      at: minutesBefore(Math.floor((index / Math.max(count, 1)) * 60)),
      level: random() > 0.15 ? "error" : "warn",
      endpoint: profile.endpoints[Math.floor(random() * profile.endpoints.length)]!,
      message: signature,
      traceId: traceId(random),
      ...(bloated ? { stack: STACK_FRAMES.join("\n    ") } : {}),
    });
  }

  return {
    service,
    query: query ?? null,
    total: signatures.length === 0 ? 0 : total,
    returned: entries.length,
    truncated: !bloated && entries.length < total,
    topSignatures,
    entries,
  };
}

// --- Release health -----------------------------------------------------------------------

export type ReleaseVerdict = "go" | "hold" | "rollback";

export interface ReleaseCheck {
  readonly name: string;
  readonly status: "pass" | "warn" | "fail";
  readonly detail: string;
}

export interface ReleaseHealth {
  readonly service: ServiceName;
  readonly currentVersion: string;
  readonly candidateVersion: string;
  readonly verdict: ReleaseVerdict;
  readonly checks: ReleaseCheck[];
  readonly blockers: string[];
  readonly evaluatedAt: string;
  readonly canary?: {
    readonly samples: { readonly at: string; readonly errorRate: number }[];
  };
}

export function buildReleaseHealth(
  service: ServiceName,
  candidate: string | undefined,
  bloated: boolean,
): ReleaseHealth {
  const profile = PROFILES[service];
  const random = seeded(`release:${service}:${candidate ?? profile.candidate}`);
  const canaryErrorRate = round(profile.errorRate * (1.1 + random() * 0.5), 4);
  const checks: ReleaseCheck[] = [
    {
      name: "canary-error-rate",
      status: canaryErrorRate > 0.05 ? "fail" : canaryErrorRate > 0.02 ? "warn" : "pass",
      detail: `canary error rate ${pct(canaryErrorRate)} (budget 2%)`,
    },
    {
      name: "saturation-headroom",
      status: profile.saturation > 0.9 ? "fail" : profile.saturation > 0.75 ? "warn" : "pass",
      detail: `peak saturation ${pct(profile.saturation)} (limit 75%)`,
    },
    {
      name: "migrations",
      status: service === "checkout-api" ? "warn" : "pass",
      detail:
        service === "checkout-api"
          ? "migration 0142_add_promo_code_v2 not yet applied in eu-west-1"
          : "all migrations applied",
    },
    { name: "error-budget", status: "pass", detail: "41% of 30-day error budget remaining" },
  ];
  const blockers = checks
    .filter((check) => check.status === "fail")
    .map((check) => `${check.name}: ${check.detail}`);
  const verdict: ReleaseVerdict =
    blockers.length >= 2 ? "rollback" : blockers.length === 1 ? "hold" : "go";

  return {
    service,
    currentVersion: profile.version,
    candidateVersion: candidate ?? profile.candidate,
    verdict,
    checks,
    blockers,
    evaluatedAt: SCENARIO_CLOCK,
    ...(bloated
      ? {
          canary: {
            samples: Array.from({ length: 3000 }, (_, index) => ({
              at: minutesBefore(index / 10),
              errorRate: round(canaryErrorRate * (0.7 + random() * 0.6), 5),
            })),
          },
        }
      : {}),
  };
}

// --- Mitigation planning ------------------------------------------------------------------

export const MITIGATIONS = ["rollback", "feature_flag_off", "scale_out", "config_patch"] as const;
export type Mitigation = (typeof MITIGATIONS)[number];

export interface MitigationPlan {
  readonly patchId: string;
  readonly service: ServiceName;
  readonly mitigation: Mitigation;
  readonly summary: string;
  readonly steps: readonly string[];
  readonly risk: "low" | "medium" | "high";
  readonly blastRadius: string;
  readonly rollbackPlan: string;
}

export function planMitigation(
  service: ServiceName,
  mitigation: Mitigation,
  reason: string,
): MitigationPlan {
  const profile = PROFILES[service];
  const patchId = `patch_${hashSeed(`${service}:${mitigation}:${reason}`).toString(36)}`;
  const plans: Record<Mitigation, Omit<MitigationPlan, "patchId" | "service" | "mitigation">> = {
    rollback: {
      summary: `Roll ${service} back from ${profile.version} to the previous stable build.`,
      steps: [
        `Freeze deploys for ${service}`,
        `Shift 100% of traffic to the previous stable build`,
        `Watch error rate for 10 minutes`,
      ],
      risk: "medium",
      blastRadius: `all ${service} traffic (~${profile.rps} rps)`,
      rollbackPlan: `Re-promote ${profile.version} if the previous build regresses.`,
    },
    feature_flag_off: {
      summary: `Disable the promo_code_v2 flag for ${service}.`,
      steps: ["Set flag promo_code_v2=false", "Purge edge config cache", "Verify checkout success"],
      risk: "low",
      blastRadius: "users in the promo_code_v2 cohort",
      rollbackPlan: "Re-enable the flag.",
    },
    scale_out: {
      summary: `Scale ${service} out by 50% to relieve saturation (${pct(profile.saturation)}).`,
      steps: ["Raise min replicas by 50%", "Raise pg pool max from 40 to 60", "Watch saturation"],
      risk: "low",
      blastRadius: "capacity only; no code change",
      rollbackPlan: "Restore previous replica and pool settings.",
    },
    config_patch: {
      summary: `Raise ${service} upstream timeout from 2500ms to 4000ms.`,
      steps: ["Patch upstream_timeout_ms=4000", "Roll pods gradually", "Watch p99 latency"],
      risk: "medium",
      blastRadius: `${service} requests to payments-worker`,
      rollbackPlan: "Revert upstream_timeout_ms to 2500.",
    },
  };
  return { patchId, service, mitigation, ...plans[mitigation] };
}

export function pct(rate: number): string {
  return `${round(rate * 100, 1)}%`;
}
