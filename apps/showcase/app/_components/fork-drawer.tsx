"use client";

import type { ForkRequest, ForkResponse, TraceRecord } from "eve-time-travel/contracts";
import { GitBranch, Zap } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { errorMessage, forkTrace } from "../_lib/api";
import { MODEL_OVERRIDES, cx, prettyJson } from "../_lib/format";
import { Button, Drawer, ErrorNote } from "./ui";

export function ForkDrawer({
  trace,
  step,
  onClose,
  onForked,
}: {
  readonly trace: TraceRecord;
  readonly step: number | null;
  readonly onClose: () => void;
  readonly onForked: (response: ForkResponse) => void;
}) {
  const open = step !== null;
  const callsAtStep = useMemo(
    () => (step === null ? [] : trace.toolCalls.filter((call) => call.stepIndex === step)),
    [trace.toolCalls, step],
  );

  const [overrideEnabled, setOverrideEnabled] = useState(true);
  const [toolName, setToolName] = useState("");
  const [outputJson, setOutputJson] = useState("");
  const [steering, setSteering] = useState("");
  const [model, setModel] = useState("");
  const [executeLive, setExecuteLive] = useState(false);
  const [title, setTitle] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Reset the form whenever the drawer opens on a new step.
  useEffect(() => {
    if (step === null) return;
    const first = callsAtStep[0];
    setOverrideEnabled(first !== undefined);
    setToolName(first?.name ?? "");
    setOutputJson(first ? prettyJson(first.output ?? (first.error ? { error: first.error } : null)) : "{\n  \n}");
    setSteering("");
    setModel("");
    setExecuteLive(false);
    setTitle(`${trace.title} · fork @ step ${step}`);
    setError(null);
  }, [step, callsAtStep, trace.title]);

  const jsonError = useMemo(() => {
    if (!overrideEnabled) return null;
    try {
      JSON.parse(outputJson);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : "Invalid JSON";
    }
  }, [outputJson, overrideEnabled]);

  const hasChange = overrideEnabled || steering.trim().length > 0 || model.length > 0;
  const canSubmit = step !== null && hasChange && jsonError === null && !submitting;

  function pickTool(name: string) {
    setToolName(name);
    const call = callsAtStep.find((item) => item.name === name);
    if (call) setOutputJson(prettyJson(call.output ?? (call.error ? { error: call.error } : null)));
  }

  async function submit() {
    if (step === null || !canSubmit) return;
    setSubmitting(true);
    setError(null);
    const body: ForkRequest = {
      branchStepIndex: step,
      ...(overrideEnabled
        ? { overrideToolName: toolName || undefined, overrideToolOutput: JSON.parse(outputJson) as unknown }
        : {}),
      ...(steering.trim() ? { injectedSteering: steering.trim() } : {}),
      ...(model ? { modelOverride: model } : {}),
      ...(title.trim() ? { title: title.trim() } : {}),
      executeLive,
    };
    try {
      const response = await forkTrace(trace.sessionId, body);
      onForked(response);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={`Fork from Step ${step ?? ""}`}
      subtitle={`${trace.sessionId} · ${trace.model}`}
      icon={<GitBranch className="size-4" />}
      footer={
        <div className="flex items-center justify-between gap-3">
          <span className="font-mono text-[10px] text-ink-faint">
            POST /traces/{"{id}"}/fork · {executeLive ? "live re-execution" : "simulated counterfactual"}
          </span>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={submitting}
              disabled={!canSubmit}
              icon={<GitBranch className="size-3.5" />}
              onClick={() => void submit()}
            >
              Create fork
            </Button>
          </div>
        </div>
      }
    >
      <form
        className="space-y-5 px-5 py-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field label="Fork title" htmlFor="fork-title">
          <input
            id="fork-title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            className="h-8 w-full rounded-md border border-hairline-strong bg-canvas px-2.5 text-[13px] focus:border-zinc-500 focus:outline-none"
          />
        </Field>

        <section className="space-y-2 rounded-md border border-hairline p-3">
          <label className="flex items-center gap-2 text-[13px] font-medium">
            <input
              type="checkbox"
              checked={overrideEnabled}
              onChange={(event) => setOverrideEnabled(event.target.checked)}
              className="accent-[#0070f3]"
            />
            Override tool output
          </label>
          <p className="font-mono text-[10px] text-ink-faint">
            Replace what the tool returned at this step; every later step is re-derived from the new value.
          </p>
          {overrideEnabled ? (
            <>
              <Field label="Tool" htmlFor="fork-tool">
                {callsAtStep.length > 0 ? (
                  <select
                    id="fork-tool"
                    value={toolName}
                    onChange={(event) => pickTool(event.target.value)}
                    className="h-8 w-full rounded-md border border-hairline-strong bg-canvas px-2 font-mono text-xs focus:border-zinc-500 focus:outline-none"
                  >
                    {callsAtStep.map((call) => (
                      <option key={call.callId} value={call.name}>
                        {call.name} · {call.status}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    id="fork-tool"
                    value={toolName}
                    onChange={(event) => setToolName(event.target.value)}
                    placeholder="tool name (no call recorded at this step)"
                    className="h-8 w-full rounded-md border border-hairline-strong bg-canvas px-2.5 font-mono text-xs focus:border-zinc-500 focus:outline-none"
                  />
                )}
              </Field>
              <Field label="Override output (JSON)" htmlFor="fork-json" error={jsonError}>
                <textarea
                  id="fork-json"
                  value={outputJson}
                  onChange={(event) => setOutputJson(event.target.value)}
                  spellCheck={false}
                  rows={10}
                  className={cx(
                    "w-full resize-y rounded-md border bg-canvas p-2.5 font-mono text-[11px] leading-relaxed focus:outline-none",
                    jsonError ? "border-rose-800 focus:border-rose-600" : "border-hairline-strong focus:border-zinc-500",
                  )}
                />
              </Field>
            </>
          ) : null}
        </section>

        <Field label="Inject steering message" htmlFor="fork-steer" hint="Sent to the model right after the branch point.">
          <textarea
            id="fork-steer"
            value={steering}
            onChange={(event) => setSteering(event.target.value)}
            rows={3}
            placeholder="e.g. The upstream is degraded — fall back to the cached orders snapshot."
            className="w-full resize-y rounded-md border border-hairline-strong bg-canvas p-2.5 text-[13px] focus:border-zinc-500 focus:outline-none"
          />
        </Field>

        <fieldset className="space-y-1.5">
          <legend className="mb-1.5 font-mono text-[10px] uppercase tracking-wider text-ink-faint">Model override</legend>
          <div className="grid grid-cols-2 gap-1.5">
            {[{ id: "", label: `Keep ${trace.model}` }, ...MODEL_OVERRIDES].map((option) => (
              <label
                key={option.id || "keep"}
                className={cx(
                  "flex cursor-pointer flex-col rounded-md border px-2.5 py-2 transition-colors",
                  model === option.id ? "border-accent bg-accent-soft" : "border-hairline hover:border-hairline-strong",
                )}
              >
                <input
                  type="radio"
                  name="fork-model"
                  value={option.id}
                  checked={model === option.id}
                  onChange={() => setModel(option.id)}
                  className="sr-only"
                />
                <span className="truncate text-xs font-medium">{option.label}</span>
                <span className="truncate font-mono text-[10px] text-ink-faint">{option.id || "inherit"}</span>
              </label>
            ))}
          </div>
        </fieldset>

        <label className="flex items-start gap-2.5 rounded-md border border-hairline p-3">
          <input
            type="checkbox"
            checked={executeLive}
            onChange={(event) => setExecuteLive(event.target.checked)}
            className="mt-0.5 accent-[#0070f3]"
          />
          <span>
            <span className="flex items-center gap-1.5 text-[13px] font-medium">
              <Zap className="size-3.5 text-amber-300" /> Execute live
            </span>
            <span className="mt-0.5 block font-mono text-[10px] leading-relaxed text-ink-faint">
              Re-run the branch on a real eve session via the AI Gateway instead of a simulated counterfactual. Costs
              real tokens.
            </span>
          </span>
        </label>

        {!hasChange ? (
          <p className="font-mono text-[11px] text-amber-300">Change at least one thing: output, steering, or model.</p>
        ) : null}
        {error ? <ErrorNote message={error} /> : null}
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
    </Drawer>
  );
}

function Field({
  label,
  htmlFor,
  hint,
  error,
  children,
}: {
  readonly label: string;
  readonly htmlFor: string;
  readonly hint?: string;
  readonly error?: string | null;
  readonly children: React.ReactNode;
}) {
  return (
    <div className="space-y-1">
      <label htmlFor={htmlFor} className="block font-mono text-[10px] uppercase tracking-wider text-ink-faint">
        {label}
      </label>
      {children}
      {error ? (
        <p className="font-mono text-[10px] text-rose-300">{error}</p>
      ) : hint ? (
        <p className="font-mono text-[10px] text-ink-faint">{hint}</p>
      ) : null}
    </div>
  );
}
