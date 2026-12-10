"use client";

import type { StepDiffEntry } from "eve-time-travel/contracts";
import { GitBranch } from "lucide-react";
import { useMemo, useState } from "react";
import { errorMessage } from "../_lib/api";
import { STATUS_STYLES, cx, formatDuration, formatSigned, shortId } from "../_lib/format";
import { useDiffQuery } from "../_lib/queries";
import { wordDiff } from "../_lib/text-diff";
import { Button, ErrorNote, Spinner, Stat, StatGrid } from "./ui";

export interface DiffPair {
  readonly base: string;
  readonly fork: string;
}

const CHIP: Record<StepDiffEntry["status"], { readonly label: string; readonly className: string }> = {
  identical: { label: "same", className: "font-medium text-ink-muted" },
  modified: { label: "changed", className: "font-semibold text-orange-t" },
  added: { label: "added", className: "font-semibold text-olive" },
  removed: { label: "removed", className: "font-semibold text-ruby" },
};

function ArrowTo() {
  return (
    <svg width="14" height="10" viewBox="0 0 14 10" role="img" aria-label="to">
      <path d="M1 5h11M8.5 1.5 12 5 8.5 8.5" fill="none" stroke="#4A4B45" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** The trajectory diff between a run and its fork. Selecting a row moves the dial to that step. */
export function DiffViewer({
  pair,
  selectedStep,
  onSelectStep,
  onCreateFork,
  createForkStep,
}: {
  readonly pair: DiffPair | null;
  readonly selectedStep: number | null;
  readonly onSelectStep: (step: number) => void;
  readonly onCreateFork?: () => void;
  readonly createForkStep: number | null;
}) {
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
  const replyChunks = useMemo(() => (diff ? wordDiff(diff.replyDiff.baseReply, diff.replyDiff.forkReply) : []), [diff]);

  if (!pair) {
    return (
      <div>
        <h3 className="text-[15px] font-semibold">Trajectory diff</h3>
        <div className="mt-3.5 flex flex-col items-start gap-2.5 rounded-xl border border-dashed border-rule p-4.5">
          <p className="max-w-[60ch] text-[13.5px] text-ink-muted">
            No fork to compare yet. Create a fork to see which steps change and how the outcome moves.
          </p>
          {onCreateFork && createForkStep !== null ? (
            <Button variant="go" icon={<GitBranch className="size-3.5" aria-hidden />} onClick={onCreateFork}>
              Create fork at step {createForkStep}
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-[15px] font-semibold [overflow-wrap:anywhere]">
            {shortId(pair.base)} against {shortId(pair.fork)}
          </h3>
          <p className="mt-0.5 text-[13.5px] text-ink-muted">
            Tinted rows changed after the fork. Select a row to move the dial there.
          </p>
        </div>
        <label className="flex items-center gap-1.5 text-[13px] text-ink-muted">
          <input
            type="checkbox"
            checked={hideIdentical}
            onChange={(event) => setHideIdentical(event.target.checked)}
            className="accent-[#1A1B18]"
          />
          Only changes
          {diffQuery.isFetching && diff ? <Spinner className="size-3" /> : null}
        </label>
      </div>

      {diffQuery.isFetching && !diff ? (
        <div className="flex items-center justify-center gap-2 py-12 font-mono text-[13px] text-ink-muted">
          <Spinner /> Diffing trajectories…
        </div>
      ) : null}
      {diffQuery.error ? <ErrorNote message={errorMessage(diffQuery.error)} onRetry={() => void diffQuery.refetch()} /> : null}

      {diff ? (
        <>
          <StatGrid>
            <Stat label="First divergence" value={diff.firstDivergentStep === null ? "none" : `step ${diff.firstDivergentStep}`} />
            <Stat
              label="Token change"
              value={formatSigned(diff.tokenDelta)}
              tone={diff.tokenDelta < 0 ? "good" : diff.tokenDelta > 0 ? "bad" : "neutral"}
            />
            <Stat
              label="Duration change"
              value={formatSigned(diff.durationDeltaMs, formatDuration)}
              tone={diff.durationDeltaMs < 0 ? "good" : diff.durationDeltaMs > 0 ? "bad" : "neutral"}
            />
            <Stat
              label={diff.outcomeChanged ? "Outcome changed" : "Outcome unchanged"}
              value={
                <>
                  <span className={STATUS_STYLES[diff.baseStatus].text}>{diff.baseStatus}</span>
                  <ArrowTo />
                  <span className={STATUS_STYLES[diff.forkStatus].text}>{diff.forkStatus}</span>
                </>
              }
            />
          </StatGrid>

          <div className="max-h-[360px] overflow-auto">
            <table className="w-full table-fixed border-collapse text-[13px]">
              <colgroup>
                <col className="w-[12%]" />
                <col />
                <col />
                <col className="w-[14%] max-[560px]:w-0" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col" className="border-b border-rule px-2 py-1.5 text-left text-[12px] font-semibold text-ink-muted">
                    Step
                  </th>
                  <th scope="col" className="border-b border-rule px-2 py-1.5 text-left text-[12px] font-semibold text-ink-muted">
                    Base
                  </th>
                  <th scope="col" className="border-b border-rule px-2 py-1.5 text-left text-[12px] font-semibold text-ink-muted">
                    Fork
                  </th>
                  <th
                    scope="col"
                    className="border-b border-rule px-2 py-1.5 text-left text-[12px] font-semibold text-ink-muted max-[560px]:hidden"
                  >
                    Change
                  </th>
                </tr>
              </thead>
              <tbody>
                {steps.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-2 py-6 text-center font-mono text-[12.5px] text-ink-muted">
                      No steps to show.
                    </td>
                  </tr>
                ) : (
                  steps.map((step) => {
                    const changed = step.status !== "identical";
                    const selected = step.stepIndex === selectedStep;
                    return (
                      <tr
                        key={`${step.stepIndex}-${step.status}`}
                        tabIndex={0}
                        aria-current={selected ? "step" : undefined}
                        onClick={() => onSelectStep(step.stepIndex)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            onSelectStep(step.stepIndex);
                          }
                        }}
                        className={cx(
                          "cursor-pointer align-top outline-none hover:[&>td]:bg-[#efece3] focus-visible:[&>td]:bg-[#efece3]",
                          changed && "[&>td]:bg-[#f3efe5]",
                          selected && "[&>td:first-child]:shadow-[inset_2px_0_0_var(--orange)]",
                        )}
                      >
                        <td className="border-b border-hair px-2 py-1.5 font-mono text-[12.5px]">
                          {step.stepIndex}
                          {step.stepIndex === diff.firstDivergentStep ? (
                            <span className="block text-[11px] text-orange-t">branch</span>
                          ) : null}
                        </td>
                        <DiffSide tool={step.baseTool} preview={step.baseOutputPreview} tone={changed ? "was" : undefined} muted={step.status === "added"} />
                        <DiffSide tool={step.forkTool} preview={step.forkOutputPreview} tone={changed ? "now" : undefined} muted={step.status === "removed"} />
                        <td className="border-b border-hair px-2 py-1.5 max-[560px]:hidden">
                          <span className={cx("text-[12px]", CHIP[step.status].className)}>{CHIP[step.status].label}</span>
                          <span className="tabular block font-mono text-[11px] text-ink-muted">
                            {formatSigned(step.tokenDelta)} tok
                          </span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>

          <div className="space-y-2">
            <h4 className="text-[12.5px] font-semibold text-ink-muted">Final reply</h4>
            <div className="grid gap-2 md:grid-cols-2">
              <ReplyPane label="Base" text={diff.replyDiff.baseReply} />
              <ReplyPane label="Fork" text={diff.replyDiff.forkReply} />
            </div>
            <div className="rounded-lg border border-hair bg-stage p-3 text-[13.5px] leading-relaxed">
              {replyChunks.length === 0 ? (
                <span className="font-mono text-[12.5px] text-ink-muted">Both replies are empty.</span>
              ) : (
                replyChunks.map((chunk, index) => (
                  <span
                    key={index}
                    className={cx(
                      chunk.op === "add" && "rounded-sm bg-olive/15 text-olive",
                      chunk.op === "del" && "rounded-sm bg-ruby/10 text-ruby line-through decoration-ruby/60",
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
  );
}

function DiffSide({
  tool,
  preview,
  tone,
  muted,
}: {
  readonly tool?: string;
  readonly preview?: string;
  readonly tone?: "was" | "now";
  readonly muted: boolean;
}) {
  return (
    <td className={cx("min-w-0 border-b border-hair px-2 py-1.5 [overflow-wrap:anywhere]", muted && "opacity-55")}>
      <span className={cx("block font-mono text-[12.5px]", tone === "was" ? "text-ruby" : tone === "now" ? "text-olive" : "text-ink")}>
        {tool ?? "none"}
      </span>
      {preview ? <span className="mt-0.5 line-clamp-2 block font-mono text-[11.5px] text-ink-muted">{preview}</span> : null}
    </td>
  );
}

function ReplyPane({ label, text }: { readonly label: string; readonly text: string }) {
  return (
    <div className="rounded-lg border border-hair bg-sheet p-3">
      <div className="mb-1 text-[12px] font-semibold text-ink-muted">{label}</div>
      <p className="max-h-40 overflow-y-auto whitespace-pre-wrap text-[13px] leading-relaxed text-ink">{text || "No reply."}</p>
    </div>
  );
}
