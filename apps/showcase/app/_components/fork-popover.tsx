"use client";

import { Popover, PopoverClose, PopoverContent, PopoverTitle, PopoverTrigger } from "@ui-sdk/react/popover";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import type { ForkRequest, TraceRecord } from "eve-time-travel/contracts";
import { useMemo, useState } from "react";
import { forkModelOptions, type ModelRouteKind } from "../../agent/lib/model-route";
import { formatBytes, formatDuration, prettyJson } from "../_lib/format";
import { modelName, type TimelineStep } from "../_lib/timeline";

function stepSummary(step: TimelineStep): string {
  const ms = step.toolMs ?? step.modelMs;
  if (step.error) return `${step.name} failed after ${formatDuration(ms)}: ${step.error.split(":")[0]}.`;
  if (step.status === "paused") return `${step.name} is waiting for approval.`;
  if (!step.call) return `The model replied in ${formatDuration(ms)}.`;
  const context = step.bytesInContext > 0 ? `; ${formatBytes(step.bytesInContext)} entered context` : "";
  return `${step.name} completed in ${formatDuration(ms)}${context}.`;
}

/** What "Live" does on each model route, in the form's hint and its agent-facing confirmation. */
const LIVE_HINT: Record<ModelRouteKind, string> = {
  gateway: "Re-runs the branch on a real eve session through the AI Gateway. Costs real tokens.",
  anthropic: "Re-runs the branch on a real eve session, calling Claude directly on the Anthropic API. Costs real tokens.",
  mock: "Re-runs the branch on a real eve session with the offline scripted model. No tokens are spent.",
};
const LIVE_CONFIRM: Record<ModelRouteKind, string> = {
  gateway: "Re-runs the branch on a live eve session through the AI Gateway and spends real tokens",
  anthropic: "Re-runs the branch on a live eve session on the Anthropic API and spends real tokens",
  mock: "Re-runs the branch on a live eve session with the offline scripted model",
};

/**
 * The fork form, anchored to the header's primary button: patch the step's tool output, add a
 * steering message, or swap the model, then run it simulated (free) or live (real tokens).
 */
export function ForkPopover({
  trace,
  step,
  open,
  onOpenChange,
  onSubmit,
  error,
  onAskDebugger,
  askLabel,
  modelRoute,
}: {
  readonly trace: TraceRecord;
  readonly step: TimelineStep | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSubmit: (body: ForkRequest) => void;
  readonly error: string | null;
  readonly onAskDebugger: () => void;
  readonly askLabel: string;
  readonly modelRoute: ModelRouteKind;
}) {
  return (
    <Popover open={open} onOpenChange={(next) => onOpenChange(next)}>
      <PopoverTrigger className="tt-btn primary" disabled={!step} aria-keyshortcuts="F">
        Fork at step {step?.stepIndex ?? 0}
        <kbd className="tt-kbd">F</kbd>
      </PopoverTrigger>
      <PopoverContent className="tt-pop" side="bottom" align="end" sideOffset={8} collisionPadding={16} initialFocus="#tt-fork-run">
        {step ? (
          <ForkForm
            key={`${trace.sessionId}:${step.stepIndex}`}
            trace={trace}
            step={step}
            error={error}
            onSubmit={(body) => {
              onSubmit(body);
              onOpenChange(false);
            }}
            onAskDebugger={() => {
              onOpenChange(false);
              onAskDebugger();
            }}
            askLabel={askLabel}
            modelRoute={modelRoute}
          />
        ) : null}
      </PopoverContent>
    </Popover>
  );
}

function ForkForm({
  trace,
  step,
  error,
  onSubmit,
  onAskDebugger,
  askLabel,
  modelRoute,
}: {
  readonly trace: TraceRecord;
  readonly step: TimelineStep;
  readonly error: string | null;
  readonly onSubmit: (body: ForkRequest) => void;
  readonly onAskDebugger: () => void;
  readonly askLabel: string;
  readonly modelRoute: ModelRouteKind;
}) {
  const calls = useMemo(() => trace.toolCalls.filter((call) => call.stepIndex === step.stepIndex), [trace.toolCalls, step.stepIndex]);
  const first = calls[0];
  const recorded = first ? prettyJson(first.output ?? (first.error ? { error: first.error } : null)) : "";
  const [patch, setPatch] = useState(false);
  const [toolName, setToolName] = useState(first?.name ?? "");
  const [outputJson, setOutputJson] = useState(recorded);
  const [steering, setSteering] = useState("");
  const [model, setModel] = useState("");
  const [mode, setMode] = useState<"simulated" | "live">("simulated");
  const [title, setTitle] = useState("");

  const jsonError = useMemo(() => {
    if (!patch) return null;
    try {
      JSON.parse(outputJson);
      return null;
    } catch (err) {
      return err instanceof Error ? err.message : "Invalid JSON";
    }
  }, [outputJson, patch]);

  const hasChange = patch || steering.trim().length > 0 || model.length > 0;
  const canSubmit = hasChange && jsonError === null;

  const autoTitle = useMemo(() => {
    const bits: string[] = [];
    if (patch && toolName) bits.push(`patched ${toolName} output`);
    if (steering.trim()) bits.push("steering");
    if (model) bits.push(modelName(model));
    return `Fork: ${bits.length > 0 ? bits.join(" + ") : "replay"} at step ${step.stepIndex}`;
  }, [patch, toolName, steering, model, step.stepIndex]);

  function submit() {
    if (!canSubmit) return;
    onSubmit({
      branchStepIndex: step.stepIndex,
      ...(patch ? { overrideToolName: toolName || undefined, overrideToolOutput: JSON.parse(outputJson) as unknown } : {}),
      ...(steering.trim() ? { injectedSteering: steering.trim() } : {}),
      ...(model ? { modelOverride: model } : {}),
      title: title.trim() || autoTitle,
      executeLive: mode === "live",
    });
  }

  return (
    <>
      <PopoverTitle render={<h3 />}>
        Fork at step {step.stepIndex}. <span className="tt-soft">{stepSummary(step)}</span>
      </PopoverTitle>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        {first ? (
          <>
            <span className="lab">Output</span>
            <div>
              <label className="tt-check" style={{ paddingTop: 6 }}>
                <input type="checkbox" checked={patch} onChange={(event) => setPatch(event.target.checked)} />
                <span>
                  Replace what{" "}
                  {calls.length > 1 ? (
                    <select
                      aria-label="Tool to patch"
                      className="tt-field"
                      style={{ display: "inline-block", width: "auto", height: 24 }}
                      value={toolName}
                      onChange={(event) => {
                        setToolName(event.target.value);
                        const call = calls.find((item) => item.name === event.target.value);
                        if (call) setOutputJson(prettyJson(call.output ?? (call.error ? { error: call.error } : null)));
                      }}
                    >
                      {calls.map((call) => (
                        <option key={call.callId} value={call.name}>
                          {call.name}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <code className="tt-mono">{toolName}</code>
                  )}{" "}
                  returned
                </span>
              </label>
              {patch ? (
                <>
                  <textarea
                    aria-label={`${toolName} output (JSON)`}
                    className="tt-field mono"
                    style={{ marginTop: 8 }}
                    rows={7}
                    spellCheck={false}
                    value={outputJson}
                    aria-invalid={jsonError !== null}
                    onChange={(event) => setOutputJson(event.target.value)}
                  />
                  {jsonError ? <p className="hint err">{jsonError}</p> : <p className="hint">Every later step is re-derived from this value.</p>}
                </>
              ) : null}
            </div>
          </>
        ) : null}

        <label className="lab" htmlFor="tt-fork-steer">
          Steering
        </label>
        <textarea
          id="tt-fork-steer"
          className="tt-field"
          rows={2}
          value={steering}
          placeholder={`Sent to the model right after step ${step.stepIndex}.`}
          onChange={(event) => setSteering(event.target.value)}
        />

        <label className="lab" htmlFor="tt-fork-model">
          Model
        </label>
        <select id="tt-fork-model" className="tt-field" value={model} onChange={(event) => setModel(event.target.value)}>
          <option value="">Keep {modelName(trace.model)}</option>
          {forkModelOptions(modelRoute).map((option) => (
            <option key={option.id} value={option.id}>
              {option.label}
            </option>
          ))}
        </select>

        <span className="lab">Run</span>
        <div>
          <SegmentedControl className="tt-seg" aria-label="Fork mode" value={mode} onValueChange={(value) => value && setMode(value as "simulated" | "live")}>
            <SegmentedControlIndicator className="tt-seg-ink" />
            <SegmentedControlItem value="simulated" className="tt-seg-item">
              Simulated
            </SegmentedControlItem>
            <SegmentedControlItem
              value="live"
              className="tt-seg-item"
              data-agent-confirm={LIVE_CONFIRM[modelRoute]}
            >
              Live
            </SegmentedControlItem>
          </SegmentedControl>
          <p className="hint">
            {mode === "live"
              ? LIVE_HINT[modelRoute]
              : "A counterfactual replay; no tokens are spent."}
          </p>
        </div>

        <label className="lab" htmlFor="tt-fork-title">
          Title
        </label>
        <input
          id="tt-fork-title"
          className="tt-field"
          value={title}
          placeholder={autoTitle}
          maxLength={200}
          onChange={(event) => setTitle(event.target.value)}
        />

        {error ? <p className="full hint err" role="alert">{error}</p> : null}

        <div className="acts">
          <button id="tt-fork-run" type="submit" className="tt-btn primary" disabled={!canSubmit} title={hasChange ? undefined : "Change the output, the steering or the model first"}>
            {mode === "live" ? "Run live fork" : "Run simulated fork"}
            <svg className="arrow" width="10" height="10" viewBox="0 0 10 10" aria-hidden>
              <path className="shaft" d="M0 5h7" stroke="currentColor" strokeWidth="1.6" />
              <path className="head" d="M1 1l4 4-4 4" stroke="currentColor" strokeWidth="1.6" fill="none" />
            </svg>
          </button>
          <PopoverClose className="tt-link">Cancel</PopoverClose>
          <span className="spacer" />
          <button type="button" className="tt-link" onClick={onAskDebugger}>
            {askLabel}
          </button>
        </div>
        {!hasChange ? <p className="full hint">Change one thing: the output, the steering or the model.</p> : null}
      </form>
    </>
  );
}
