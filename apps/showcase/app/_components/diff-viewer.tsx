"use client";

import type { StepDiffEntry } from "eve-time-travel/contracts";
import { GitCompareArrows } from "lucide-react";
import { useMemo, useState } from "react";
import { errorMessage } from "../_lib/api";
import { STATUS_STYLES, cx, formatDuration, formatSigned, shortId } from "../_lib/format";
import { useDiffQuery } from "../_lib/queries";
import { wordDiff } from "../_lib/text-diff";
import { Badge, ErrorNote, Spinner, Stat } from "./ui";

export interface DiffPair {
  readonly base: string;
  readonly fork: string;
}

const ROW_TONE: Record<StepDiffEntry["status"], string> = {
  identical: "border-l-transparent",
  modified: "border-l-amber-400 bg-amber-400/[0.04]",
  added: "border-l-emerald-400 bg-emerald-400/[0.04]",
  removed: "border-l-rose-400 bg-rose-400/[0.04]",
};

const STATUS_BADGE: Record<StepDiffEntry["status"], string> = {
  identical: "border-hairline-strong text-ink-faint",
  modified: "border-amber-400/40 text-amber-300",
  added: "border-emerald-400/40 text-emerald-300",
  removed: "border-rose-400/40 text-rose-300",
};

/** The trajectory diff between a trace and one of its forks, for the inspector's Diff tab. */
export function DiffViewer({ pair }: { readonly pair: DiffPair | null }) {
  const [hideIdentical, setHideIdentical] = useState(false);
  const diffQuery = useDiffQuery(pair?.base ?? null, pair?.fork ?? null);
  // keepPreviousData can hand back the previous pair's diff while the new one loads; only show a match.
  const diff =
    diffQuery.data && pair && diffQuery.data.baseSessionId === pair.base && diffQuery.data.forkSessionId === pair.fork
      ? diffQuery.data
      : null;

  const steps = useMemo(
    () => (diff ? diff.steps.filter((step) => !hideIdentical || step.status !== "identical") : []),
    [diff, hideIdentical],
  );
  const replyChunks = useMemo(
    () => (diff ? wordDiff(diff.replyDiff.baseReply, diff.replyDiff.forkReply) : []),
    [diff],
  );

  if (!pair) {
    return (
      <div className="flex flex-col items-center justify-center px-8 py-14 text-center">
        <GitCompareArrows className="mb-3 size-6 text-ink-muted" />
        <p className="text-sm font-medium">No fork selected</p>
        <p className="mt-1 max-w-sm text-xs leading-relaxed text-ink-faint">
          Fork a step from the Waterfall tab, or choose <span className="text-ink-muted">Diff</span> on an existing
          branch, to compare the trajectories here.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2 truncate font-mono text-[11px] text-ink-faint">
        <GitCompareArrows className="size-3.5 shrink-0" />
        <span className="truncate">
          {pair.base} → {pair.fork}
        </span>
        {diffQuery.isFetching && diff ? <Spinner className="size-3" /> : null}
      </div>
      <div className="space-y-4">
        {diffQuery.isFetching && !diff ? (
          <div className="flex items-center justify-center gap-2 py-16 font-mono text-xs text-ink-faint">
            <Spinner /> Diffing trajectories…
          </div>
        ) : null}
        {diffQuery.error ? (
          <ErrorNote message={errorMessage(diffQuery.error)} onRetry={() => void diffQuery.refetch()} />
        ) : null}

        {diff ? (
          <>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
              <Stat
                label="first divergence"
                value={diff.firstDivergentStep === null ? "none" : `step ${diff.firstDivergentStep}`}
              />
              <Stat
                label="token Δ"
                value={formatSigned(diff.tokenDelta)}
                tone={diff.tokenDelta < 0 ? "good" : diff.tokenDelta > 0 ? "bad" : "neutral"}
              />
              <Stat
                label="duration Δ"
                value={formatSigned(diff.durationDeltaMs, formatDuration)}
                tone={diff.durationDeltaMs < 0 ? "good" : diff.durationDeltaMs > 0 ? "bad" : "neutral"}
              />
              <Stat
                label="status"
                value={
                  <span>
                    <span className={STATUS_STYLES[diff.baseStatus].text}>{diff.baseStatus}</span>
                    <span className="text-ink-faint"> → </span>
                    <span className={STATUS_STYLES[diff.forkStatus].text}>{diff.forkStatus}</span>
                  </span>
                }
              />
              <Stat
                label="outcome"
                value={diff.outcomeChanged ? "changed" : "unchanged"}
                tone={diff.outcomeChanged ? "good" : "neutral"}
              />
            </div>

            <div className="overflow-hidden rounded-md border border-hairline">
              <div className="flex items-center justify-between border-b border-hairline bg-canvas px-3 py-1.5">
                <div className="grid flex-1 grid-cols-2 font-mono text-[10px] uppercase tracking-wider text-ink-faint">
                  <span>base · {shortId(diff.baseSessionId)}</span>
                  <span>fork · {shortId(diff.forkSessionId)}</span>
                </div>
                <label className="flex items-center gap-1.5 font-mono text-[10px] text-ink-faint">
                  <input
                    type="checkbox"
                    checked={hideIdentical}
                    onChange={(event) => setHideIdentical(event.target.checked)}
                    className="accent-brand"
                  />
                  only changes
                </label>
              </div>
              <ul className="max-h-[340px] overflow-y-auto">
                {steps.length === 0 ? (
                  <li className="px-3 py-6 text-center font-mono text-xs text-ink-faint">No steps to show.</li>
                ) : (
                  steps.map((step) => (
                    <li
                      key={`${step.stepIndex}-${step.status}`}
                      className={cx("border-b border-l-2 border-b-hairline/60 px-3 py-2 last:border-b-0", ROW_TONE[step.status])}
                    >
                      <div className="mb-1 flex flex-wrap items-center gap-2 font-mono text-[11px]">
                        <span className="text-ink-faint">step {step.stepIndex}</span>
                        <Badge className={STATUS_BADGE[step.status]}>{step.status}</Badge>
                        {step.stepIndex === diff.firstDivergentStep ? (
                          <Badge className="border-brand/50 text-sky-300">branch point</Badge>
                        ) : null}
                        <span className="text-ink-muted">{step.summary}</span>
                        <span className="tabular ml-auto text-ink-faint">
                          {formatSigned(step.tokenDelta)} tok · {formatSigned(step.durationDeltaMs, formatDuration)}
                        </span>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <StepSide tool={step.baseTool} preview={step.baseOutputPreview} muted={step.status === "added"} />
                        <StepSide tool={step.forkTool} preview={step.forkOutputPreview} muted={step.status === "removed"} />
                      </div>
                    </li>
                  ))
                )}
              </ul>
            </div>

            <div className="space-y-2">
              <div className="font-mono text-[10px] uppercase tracking-wider text-ink-faint">Final reply diff</div>
              <div className="grid gap-2 md:grid-cols-2">
                <ReplyPane label="base" text={diff.replyDiff.baseReply} />
                <ReplyPane label="fork" text={diff.replyDiff.forkReply} />
              </div>
              <div className="rounded-md border border-hairline bg-canvas p-3 text-[13px] leading-relaxed">
                {replyChunks.length === 0 ? (
                  <span className="font-mono text-xs text-ink-faint">Both replies are empty.</span>
                ) : (
                  replyChunks.map((chunk, index) => (
                    <span
                      key={index}
                      className={cx(
                        chunk.op === "add" && "rounded-sm bg-emerald-500/15 text-emerald-200",
                        chunk.op === "del" && "rounded-sm bg-rose-500/15 text-rose-300 line-through decoration-rose-400/60",
                        chunk.op === "same" && "text-ink-muted",
                      )}
                    >
                      {chunk.text}
                    </span>
                  ))
                )}
              </div>
            </div>
          </>
        ) : null}
      </div>
    </div>
  );
}

function StepSide({
  tool,
  preview,
  muted,
}: {
  readonly tool?: string;
  readonly preview?: string;
  readonly muted: boolean;
}) {
  return (
    <div className={cx("min-w-0 rounded bg-surface px-2 py-1.5", muted && "opacity-40")}>
      <div className="truncate font-mono text-[11px] text-ink">{tool ?? "—"}</div>
      {preview ? <div className="mt-0.5 line-clamp-2 break-all font-mono text-[10px] text-ink-faint">{preview}</div> : null}
    </div>
  );
}

function ReplyPane({ label, text }: { readonly label: string; readonly text: string }) {
  return (
    <div className="rounded-md border border-hairline bg-surface p-3">
      <div className="mb-1 font-mono text-[10px] uppercase tracking-wider text-ink-faint">{label}</div>
      <p className="max-h-40 overflow-y-auto whitespace-pre-wrap text-xs leading-relaxed text-ink-muted">{text || "—"}</p>
    </div>
  );
}
