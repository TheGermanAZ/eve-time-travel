"use client";

import type { Spec } from "@json-render/core";
import { defineRegistry, JSONUIProvider, Renderer } from "@json-render/react";
import { shadcnComponents } from "@json-render/shadcn";
import { cn } from "@/lib/utils";
import { traceReportCatalog } from "../_lib/gen-ui";

// The registry pairs the report catalog with json-render's prebuilt shadcn implementations.
const { registry } = defineRegistry(traceReportCatalog, {
  components: {
    Card: shadcnComponents.Card,
    Stack: shadcnComponents.Stack,
    Grid: shadcnComponents.Grid,
    Heading: shadcnComponents.Heading,
    Text: shadcnComponents.Text,
    Badge: shadcnComponents.Badge,
    Alert: shadcnComponents.Alert,
    Table: shadcnComponents.Table,
    Progress: shadcnComponents.Progress,
    Separator: shadcnComponents.Separator,
    Accordion: shadcnComponents.Accordion,
    Tabs: shadcnComponents.Tabs,
  },
});

/** Renders a spec decoded by `buildTraceReportSpec` or `extractJsonRenderSpecs`. */
export function GenUiRenderer({
  spec,
  loading = false,
  className,
}: {
  readonly spec: Spec;
  readonly loading?: boolean;
  readonly className?: string;
}) {
  return (
    <div className={cn("gen-ui text-sm text-foreground", className)}>
      <JSONUIProvider registry={registry}>
        <Renderer spec={spec} registry={registry} loading={loading} />
      </JSONUIProvider>
    </div>
  );
}
