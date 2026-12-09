"use client";

import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
} from "@ui-sdk/react/drawer";
import { Switch, SwitchThumb } from "@ui-sdk/react/switch";
import type { ForkRequest, ForkResponse, TraceRecord } from "eve-time-travel/contracts";
import { GitBranch, X, Zap } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "../_lib/api";
import { MODEL_OVERRIDES, cx, prettyJson } from "../_lib/format";
import { useForkTraceMutation } from "../_lib/queries";
import { Button, ErrorNote } from "./ui";

const SWITCH_CLASS =
  "relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border border-hairline-strong bg-raised transition-colors outline-none focus-visible:ring-2 focus-visible:ring-brand/70 data-checked:border-brand data-checked:bg-brand data-disabled:cursor-not-allowed data-disabled:opacity-50";
const THUMB_CLASS =
  "block size-3.5 translate-x-0.5 rounded-full bg-ink shadow transition-transform data-checked:translate-x-[1.05rem] motion-reduce:transition-none";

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
  // Keep the last step on screen while the drawer animates out.
  const [shownStep, setShownStep] = useState(step);
  if (step !== null && step !== shownStep) setShownStep(step);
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
  const fork = useForkTraceMutation();
  const submitting = fork.isPending;
  const error = fork.error ? errorMessage(fork.error) : null;
  const resetFork = fork.reset;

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
    resetFork();
  }, [step, callsAtStep, trace.title, resetFork]);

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

  function submit() {
    if (step === null || !canSubmit) return;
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
    fork.mutate({ sessionId: trace.sessionId, body }, { onSuccess: onForked });
  }

  return (
    <Drawer
      side="right"
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DrawerBackdrop className="bg-black/60" />
      <DrawerContent
        initialFocus="#fork-title"
        className="flex h-dvh w-full max-w-xl flex-col border-l border-hairline-strong bg-surface text-ink shadow-2xl shadow-black"
      >
        <div className="flex items-start justify-between gap-4 border-b border-hairline px-5 py-3.5">
          <div className="flex min-w-0 items-start gap-2.5">
            <GitBranch className="mt-0.5 size-4 text-ink-muted" />
            <div className="min-w-0">
              <DrawerTitle className="text-sm font-semibold tracking-tight">Fork from Step {shownStep ?? ""}</DrawerTitle>
              <DrawerDescription className="mt-0.5 truncate font-mono text-[11px] text-ink-faint">
                {trace.sessionId} · {trace.model}
              </DrawerDescription>
            </div>
          </div>
          <DrawerClose
            aria-label="Close"
            className="rounded p-1 text-ink-faint transition-colors hover:bg-raised hover:text-ink"
          >
            <X className="size-4" />
          </DrawerClose>
        </div>

        <form
          className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4"
          onSubmit={(event) => {
            event.preventDefault();
            submit();
          }}
        >
          <Field label="Fork title" htmlFor="fork-title">
            <Input
              id="fork-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              className="h-8 bg-canvas text-[13px]"
            />
          </Field>

          <section className="space-y-2 rounded-md border border-hairline p-3">
            <label className="flex items-center justify-between gap-3 text-[13px] font-medium">
              Override tool output
              <Switch checked={overrideEnabled} onCheckedChange={setOverrideEnabled} className={SWITCH_CLASS}>
                <SwitchThumb className={THUMB_CLASS} />
              </Switch>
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
                    <Input
                      id="fork-tool"
                      value={toolName}
                      onChange={(event) => setToolName(event.target.value)}
                      placeholder="tool name (no call recorded at this step)"
                      className="h-8 bg-canvas font-mono text-xs"
                    />
                  )}
                </Field>
                <Field label="Override output (JSON)" htmlFor="fork-json" error={jsonError}>
                  <Textarea
                    id="fork-json"
                    value={outputJson}
                    onChange={(event) => setOutputJson(event.target.value)}
                    spellCheck={false}
                    rows={10}
                    aria-invalid={jsonError !== null}
                    className="field-sizing-fixed resize-y bg-canvas font-mono text-[11px] leading-relaxed"
                  />
                </Field>
              </>
            ) : null}
          </section>

          <Field label="Inject steering message" htmlFor="fork-steer" hint="Sent to the model right after the branch point.">
            <Textarea
              id="fork-steer"
              value={steering}
              onChange={(event) => setSteering(event.target.value)}
              rows={3}
              placeholder="e.g. The upstream is degraded — fall back to the cached orders snapshot."
              className="field-sizing-fixed resize-y bg-canvas text-[13px]"
            />
          </Field>

          <fieldset className="space-y-1.5">
            <legend className="mb-1.5 font-mono text-[10px] uppercase tracking-wider text-ink-faint">Model override</legend>
            <div className="grid grid-cols-2 gap-1.5">
              {[{ id: "", label: `Keep ${trace.model}` }, ...MODEL_OVERRIDES].map((option) => (
                <label
                  key={option.id || "keep"}
                  className={cx(
                    "flex cursor-pointer flex-col rounded-md border px-2.5 py-2 transition-colors has-focus-visible:ring-2 has-focus-visible:ring-brand/70",
                    model === option.id ? "border-brand bg-brand-soft" : "border-hairline hover:border-hairline-strong",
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

          <label className="flex items-start justify-between gap-3 rounded-md border border-hairline p-3">
            <span>
              <span className="flex items-center gap-1.5 text-[13px] font-medium">
                <Zap className="size-3.5 text-amber-300" /> Execute live
              </span>
              <span className="mt-0.5 block font-mono text-[10px] leading-relaxed text-ink-faint">
                Re-run the branch on a real eve session via the AI Gateway instead of a simulated counterfactual. Costs
                real tokens.
              </span>
            </span>
            <Switch
              checked={executeLive}
              onCheckedChange={setExecuteLive}
              className={cx(SWITCH_CLASS, "mt-0.5")}
              data-agent-confirm="Re-runs the branch on a live eve session through the AI Gateway and spends real tokens"
            >
              <SwitchThumb className={THUMB_CLASS} />
            </Switch>
          </label>

          {!hasChange ? (
            <p className="font-mono text-[11px] text-amber-300">Change at least one thing: output, steering, or model.</p>
          ) : null}
          {error ? <ErrorNote message={error} /> : null}
          <button type="submit" hidden aria-hidden tabIndex={-1} />
        </form>

        <div className="flex items-center justify-between gap-3 border-t border-hairline bg-canvas/60 px-5 py-3">
          <span className="font-mono text-[10px] text-ink-faint">
            POST /traces/{"{id}"}/fork · {executeLive ? "live re-execution" : "simulated counterfactual"}
          </span>
          <div className="flex gap-2">
            <DrawerClose
              className="inline-flex h-8 items-center rounded-md border border-transparent px-3 text-[13px] font-medium text-ink-muted transition-colors hover:bg-raised hover:text-ink"
            >
              Cancel
            </DrawerClose>
            <Button
              variant="primary"
              loading={submitting}
              disabled={!canSubmit}
              icon={<GitBranch className="size-3.5" />}
              onClick={submit}
            >
              Create fork
            </Button>
          </div>
        </div>
      </DrawerContent>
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
