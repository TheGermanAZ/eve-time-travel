"use client";

import type { StepDiffEntry, TrajectoryDiff } from "eve-time-travel/contracts";
import { GitCompareArrows } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { diffTraces, errorMessage } from "../_lib/api";
import { STATUS_STYLES, cx, formatDuration, formatSigned, shortId } from "../_lib/format";
import { wordDiff } from "../_lib/text-diff";
import { Badge, ErrorNote, Modal, Spinner, Stat } from "./ui";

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

export function DiffViewer({
  pair,
  onClose,
}: {
  readonly pair: { readonly base: string; readonly fork: string } | null;
  readonly onClose: () => void;
}) {
  const [diff, setDiff] = useState<TrajectoryDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [hideIdentical, setHideIdentical] = useState(false);

  const load = useCallback(
    (signal?: AbortSignal) => {
      if (!pair) return;
      setLoading(true);
      setError(null);
      diffTraces(pair.base, pair.fork, signal)
        .then((result) => setDiff(result))
        .catch((err: unknown) => {
          if (!signal?.aborted) setError(errorMessage(err));
        })
        .finally(() => {
          if (!signal?.aborted) setLoading(false);
        });
    },
    [pair],
  );

  useEffect(() => {
    setDiff(null);
    if (!pair) return;
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [pair, load]);

  const steps = useMemo(
    () => (diff ? diff.steps.filter((step) => !hideIdentical || step.status !== "identical") : []),
    [diff, hideIdentical],
  );
  const replyChunks = useMemo(
    () => (diff ? wordDiff(diff.replyDiff.baseReply, diff.replyDiff.forkReply) : []),
    [diff],
  );

  return (
    <Modal
      open={pair !== null}
      onClose={onClose}
      width="max-w-5xl"
      icon={<GitCompareArrows className="size-4" />}
      title="Trajectory diff"
      subtitle={pair ? `${pair.base}  →  ${pair.fork}` : undefined}
    >
      <div className="space-y-4 p-5">
        {loading && !diff ? (
          <div className="flex items-center justify-center gap-2 py-16 font-mono text-xs text-ink-faint">
            <Spinner /> Diffing trajectories…
          </div>
        ) : null}
        {error ? <ErrorNote message={error} onRetry={() => load()} /> : null}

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
                    className="accent-[#0070f3]"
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
                          <Badge className="border-accent/50 text-sky-300">branch point</Badge>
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
    </Modal>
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
