import { defineCatalog, type Spec } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { shadcnComponentDefinitions } from "@json-render/shadcn/catalog";
import { Result, Schema } from "effect";
// Type-only: the built contracts module carries Node shims that must not reach the browser bundle.
import type { TraceRecord, TrajectoryDiff } from "eve-time-travel/contracts";
import { formatBytes, formatDuration, formatSigned, formatTokens, shortId } from "./format";

// Generative UI for the inspector's report tab and for ```json-render blocks in agent replies.
// The catalog uses json-render's prebuilt shadcn definitions only; every spec that reaches the
// renderer is decoded with an Effect Schema first.

export const traceReportCatalog = defineCatalog(schema, {
  components: {
    Card: shadcnComponentDefinitions.Card,
    Stack: shadcnComponentDefinitions.Stack,
    Grid: shadcnComponentDefinitions.Grid,
    Heading: shadcnComponentDefinitions.Heading,
    Text: shadcnComponentDefinitions.Text,
    Badge: shadcnComponentDefinitions.Badge,
    Alert: shadcnComponentDefinitions.Alert,
    Table: shadcnComponentDefinitions.Table,
    Progress: shadcnComponentDefinitions.Progress,
    Separator: shadcnComponentDefinitions.Separator,
    Accordion: shadcnComponentDefinitions.Accordion,
    Tabs: shadcnComponentDefinitions.Tabs,
  },
  actions: {},
});

export const REPORT_COMPONENT_TYPES = [
  "Card",
  "Stack",
  "Grid",
  "Heading",
  "Text",
  "Badge",
  "Alert",
  "Table",
  "Progress",
  "Separator",
  "Accordion",
  "Tabs",
] as const;

export type ReportComponentType = (typeof REPORT_COMPONENT_TYPES)[number];

/** The context window the report and the chat's `Context` meter measure against. */
export const CONTEXT_BUDGET_TOKENS = 200_000;

// ---------------------------------------------------------------------------
// Spec schema (Effect)
// ---------------------------------------------------------------------------

const ReportElementSchema = Schema.Struct({
  type: Schema.Literals(REPORT_COMPONENT_TYPES),
  props: Schema.Record(Schema.String, Schema.Unknown),
  children: Schema.optionalKey(Schema.Array(Schema.String)),
});

/** A flat json-render spec whose elements all come from {@link traceReportCatalog}, with every reference resolvable. */
export const ReportSpecSchema = Schema.Struct({
  root: Schema.String,
  elements: Schema.Record(Schema.String, ReportElementSchema),
}).check(
  Schema.makeFilter((spec) => {
    const issues: string[] = [];
    if (!(spec.root in spec.elements)) issues.push(`root "${spec.root}" is not an element`);
    for (const [key, element] of Object.entries(spec.elements)) {
      for (const child of element.children ?? []) {
        if (!(child in spec.elements)) issues.push(`element "${key}" references missing child "${child}"`);
      }
    }
    return issues.length === 0 ? undefined : issues;
  }),
);

export type ReportSpec = typeof ReportSpecSchema.Type;

const decodeReportSpec = Schema.decodeUnknownSync(ReportSpecSchema);
const decodeReportSpecJson = Schema.decodeUnknownResult(Schema.fromJsonString(ReportSpecSchema));

/** Widens a decoded spec to json-render's `Spec`, filling in the `children` the renderer expects. */
function toSpec(spec: ReportSpec): Spec {
  const elements: Spec["elements"] = {};
  for (const [key, element] of Object.entries(spec.elements)) {
    elements[key] = { type: element.type, props: { ...element.props }, children: [...(element.children ?? [])] };
  }
  return { root: spec.root, elements };
}

// ---------------------------------------------------------------------------
// Spec builder
// ---------------------------------------------------------------------------

type Props = Record<string, unknown>;

/** Builds a flat spec with deterministic keys, so equal input yields an equal spec. */
function specBuilder() {
  const elements: Record<string, { type: ReportComponentType; props: Props; children: string[] }> = {};
  const add = (key: string, type: ReportComponentType, props: Props, children: readonly string[] = []) => {
    elements[key] = { type, props, children: [...children] };
    return key;
  };
  return { elements, add };
}

const heading = (text: string, level: "h2" | "h3" | "h4" = "h4") => ({ text, level });
const text = (value: string, variant: "body" | "muted" | "caption" | "lead" | "code" | null = null) => ({
  text: value,
  variant,
});
const badge = (value: string, variant: "default" | "secondary" | "destructive" | "outline" = "outline") => ({
  text: value,
  variant,
});
const stack = (direction: "horizontal" | "vertical", gap: "none" | "sm" | "md" | "lg" = "sm") => ({
  direction,
  gap,
  align: null,
  justify: null,
  className: null,
});

const MAX_TOOL_ROWS = 12;
const MAX_CHANGED_STEPS = 8;

function outcomeAlert(trace: TraceRecord) {
  const failedCalls = trace.toolCalls.filter((call) => call.status === "failed");
  if (trace.status === "failed") {
    return {
      title: "Run failed",
      message:
        failedCalls.length > 0
          ? `Failing calls: ${[...new Set(failedCalls.map((call) => call.name))].join(", ")}. Fork the first failing step to test a fix.`
          : "The run failed outside a tool call. Inspect the last model step.",
      type: "error" as const,
    };
  }
  if (trace.status === "running" || trace.status === "paused") {
    return { title: `Run ${trace.status}`, message: "The trace is still being written; numbers will move.", type: "info" as const };
  }
  if (failedCalls.length > 0) {
    return {
      title: "Completed with tool failures",
      message: `${failedCalls.length} call${failedCalls.length === 1 ? "" : "s"} failed and the agent recovered.`,
      type: "warning" as const,
    };
  }
  return { title: `Run ${trace.status}`, message: "No tool failures recorded.", type: "success" as const };
}

function peakContextTokens(trace: TraceRecord): number {
  const peak = trace.tokenSeries.reduce((max, point) => Math.max(max, point.cumulativeTokens), 0);
  return peak > 0 ? peak : trace.totalTokensIn + trace.totalTokensOut;
}

/**
 * Turns a trace (and, when one is selected, its counterfactual diff) into a json-render spec for
 * the inspector's Generative Report tab. Pure: the same trace and diff always give the same spec,
 * and the result is decoded with {@link ReportSpecSchema} before it is returned.
 */
export function buildTraceReportSpec(trace: TraceRecord, diff: TrajectoryDiff | null): Spec {
  const { elements, add } = specBuilder();
  const sections: string[] = [];

  sections.push(add("outcome", "Alert", outcomeAlert(trace)));

  const failed = trace.toolCalls.filter((call) => call.status === "failed").length;
  sections.push(
    add("metrics", "Table", {
      columns: ["Metric", "Value"],
      rows: [
        ["Status", trace.status],
        ["Model", trace.model],
        ["Tokens in / out", `${formatTokens(trace.totalTokensIn)} / ${formatTokens(trace.totalTokensOut)}`],
        ["Duration", formatDuration(trace.totalDurationMs)],
        ["Tool calls", `${trace.toolCalls.length}${failed ? ` (${failed} failed)` : ""}`],
        ["Code Mode saved", trace.codeModeSavedBytes > 0 ? formatBytes(trace.codeModeSavedBytes) : "none"],
      ],
      caption: null,
    }),
  );

  const peak = peakContextTokens(trace);
  const percent = Math.min(100, Math.round((peak / CONTEXT_BUDGET_TOKENS) * 1000) / 10);
  sections.push(
    add("context", "Stack", stack("vertical"), [
      add("context-heading", "Heading", heading("Context budget")),
      add("context-progress", "Progress", {
        value: percent,
        max: 100,
        label: `Peak ${formatTokens(peak)} of ${formatTokens(CONTEXT_BUDGET_TOKENS)} tokens (${percent}%)`,
      }),
    ]),
  );

  const kindCounts = new Map<string, number>();
  for (const span of trace.spans) {
    if (span.kind === "session") continue;
    kindCounts.set(span.kind, (kindCounts.get(span.kind) ?? 0) + 1);
  }
  if (kindCounts.size > 0) {
    sections.push(
      add(
        "span-kinds",
        "Stack",
        stack("horizontal"),
        [...kindCounts].map(([kind, count]) => add(`span-kind-${kind}`, "Badge", badge(`${kind} × ${count}`, "secondary"))),
      ),
    );
  }

  sections.push(add("tools-separator", "Separator", { orientation: "horizontal" }));
  sections.push(add("tools-heading", "Heading", heading("Tool calls")));
  if (trace.toolCalls.length === 0) {
    sections.push(add("tools-empty", "Text", text("No tool calls were recorded in this trace.", "muted")));
  } else {
    const shown = trace.toolCalls.slice(0, MAX_TOOL_ROWS);
    sections.push(
      add("tools", "Table", {
        columns: ["Step", "Tool", "Status", "Duration"],
        rows: shown.map((call) => [String(call.stepIndex), call.name, call.status, formatDuration(call.durationMs)]),
        caption:
          trace.toolCalls.length > shown.length ? `First ${shown.length} of ${trace.toolCalls.length} calls` : null,
      }),
    );
  }

  if (trace.fork) {
    const changes = [
      trace.fork.overrideToolName ? `overrode ${trace.fork.overrideToolName}` : null,
      trace.fork.injectedSteering ? "injected steering" : null,
      trace.fork.modelOverride ? `switched to ${trace.fork.modelOverride}` : null,
    ].filter((change): change is string => change !== null);
    sections.push(
      add("lineage", "Alert", {
        title: `Fork of ${shortId(trace.fork.parentSessionId)} at step ${trace.fork.branchStepIndex}`,
        message: changes.length > 0 ? `This branch ${changes.join(", ")}.` : "This branch replays the parent unchanged.",
        type: "info",
      }),
    );
  }

  sections.push(add("diff-separator", "Separator", { orientation: "horizontal" }));
  sections.push(add("diff-heading", "Heading", heading("Counterfactual diff")));
  if (!diff) {
    sections.push(
      add("diff-empty", "Text", text("Open a fork's diff to add its counterfactual comparison to this report.", "muted")),
    );
  } else {
    sections.push(
      add(
        "diff-badges",
        "Stack",
        stack("horizontal"),
        [
          add("diff-outcome", "Badge", badge(diff.outcomeChanged ? "outcome changed" : "outcome unchanged", diff.outcomeChanged ? "default" : "secondary")),
          add("diff-status", "Badge", badge(`${diff.baseStatus} → ${diff.forkStatus}`)),
          add(
            "diff-divergence",
            "Badge",
            badge(diff.firstDivergentStep === null ? "no divergence" : `diverges at step ${diff.firstDivergentStep}`),
          ),
        ],
      ),
    );
    sections.push(
      add("diff-metrics", "Table", {
        columns: ["Base", "Fork", "Token Δ", "Duration Δ"],
        rows: [
          [
            shortId(diff.baseSessionId),
            shortId(diff.forkSessionId),
            formatSigned(diff.tokenDelta),
            formatSigned(diff.durationDeltaMs, formatDuration),
          ],
        ],
        caption: null,
      }),
    );
    const changed = diff.steps.filter((step) => step.status !== "identical").slice(0, MAX_CHANGED_STEPS);
    sections.push(
      changed.length === 0
        ? add("diff-steps-empty", "Text", text("Every step is identical between base and fork.", "muted"))
        : add("diff-steps", "Accordion", {
            items: changed.map((step) => ({
              title: `Step ${step.stepIndex} · ${step.status}${step.forkTool ?? step.baseTool ? ` · ${step.forkTool ?? step.baseTool}` : ""}`,
              content: [
                step.summary,
                step.baseOutputPreview ? `Base: ${step.baseOutputPreview}` : null,
                step.forkOutputPreview ? `Fork: ${step.forkOutputPreview}` : null,
                `${formatSigned(step.tokenDelta)} tokens, ${formatSigned(step.durationDeltaMs, formatDuration)}`,
              ]
                .filter((line): line is string => line !== null)
                .join("\n"),
            })),
            type: "multiple",
          }),
    );
  }

  add(
    "report",
    "Card",
    {
      title: `Trace report · ${trace.title}`,
      description: `${trace.sessionId} · ${trace.agentName} · ${trace.model}`,
      maxWidth: "full",
      centered: null,
      className: null,
    },
    [add("report-body", "Stack", stack("vertical", "md"), sections)],
  );

  return toSpec(decodeReportSpec({ root: "report", elements }));
}

// ---------------------------------------------------------------------------
// ```json-render blocks in markdown
// ---------------------------------------------------------------------------

export type JsonRenderSegment =
  | { readonly kind: "markdown"; readonly text: string }
  | { readonly kind: "spec"; readonly spec: Spec }
  | { readonly kind: "invalid"; readonly source: string; readonly error: string }
  /** A block that is still streaming in: its closing fence hasn't arrived yet. */
  | { readonly kind: "pending"; readonly source: string };

const FENCE_OPEN = /^```json-render[^\S\n]*$/m;
const FENCE_CLOSE = /^```[^\S\n]*$/m;

/**
 * Splits markdown into plain markdown and ```json-render blocks, in order. Each block's JSON is
 * decoded with {@link ReportSpecSchema}: a block that decodes becomes a `spec` segment, one that
 * doesn't becomes `invalid` with the decode error, and a block without its closing fence (still
 * streaming) becomes `pending`.
 */
export function extractJsonRenderSpecs(markdown: string): readonly JsonRenderSegment[] {
  const segments: JsonRenderSegment[] = [];
  let rest = markdown;
  for (;;) {
    const open = FENCE_OPEN.exec(rest);
    if (!open) break;
    const before = rest.slice(0, open.index);
    if (before.trim().length > 0) segments.push({ kind: "markdown", text: before });
    const bodyStart = open.index + open[0].length + 1;
    const afterOpen = rest.slice(bodyStart);
    const close = FENCE_CLOSE.exec(afterOpen);
    if (!close) {
      segments.push({ kind: "pending", source: afterOpen });
      return segments;
    }
    const source = afterOpen.slice(0, close.index).trim();
    const decoded = decodeReportSpecJson(source);
    segments.push(
      Result.isSuccess(decoded)
        ? { kind: "spec", spec: toSpec(decoded.success) }
        : { kind: "invalid", source, error: decoded.failure.message },
    );
    rest = afterOpen.slice(close.index + close[0].length);
  }
  if (rest.trim().length > 0) segments.push({ kind: "markdown", text: rest });
  return segments;
}
