"use client";

import { cx, formatDuration, formatTokens, shortId } from "../_lib/format";
import type { StationState, StepEntry } from "../_lib/steps";
import { StationGlyph } from "./ui";

const TONE: Record<StationState, string> = {
  ok: "text-teal-l",
  completed: "text-teal-l",
  code: "text-teal-l",
  override: "text-olive-l",
  error: "text-ruby-l",
  incomplete: "text-ruby-l",
  pending: "text-orange-l",
  running: "text-orange-l",
  skipped: "text-r-ink",
};

/** The recessed graphite readout: everything about the selected step, in one dark panel. */
export function Readout({
  step,
  count,
  sessionId,
  totalTokens,
}: {
  readonly step: StepEntry | undefined;
  readonly count: number;
  readonly sessionId: string;
  readonly totalTokens: number;
}) {
  if (!step) {
    return (
      <section className="tt-readout rounded-xl px-4 py-3.5 font-mono text-[13px] text-r-dim" aria-label="Step readout">
        No steps recorded for {shortId(sessionId)} yet.
      </section>
    );
  }
  const share = totalTokens > 0 ? Math.min(1, step.tokens / totalTokens) : 0;
  return (
    <section
      className="tt-readout grid grid-cols-1 gap-x-5 gap-y-2.5 rounded-xl px-4 py-3.5 font-mono sm:grid-cols-[minmax(0,1.1fr)_minmax(0,2fr)]"
      aria-live="polite"
      aria-label="Step readout"
    >
      <div className="min-w-0">
        <div className="flex flex-wrap gap-2.5 text-[12px] text-r-dim">
          <span>
            Step {step.stepIndex} · {step.position + 1} of {count}
          </span>
          <span title={sessionId}>{shortId(sessionId)}</span>
        </div>
        <div className="mt-1 text-[16px] font-semibold [overflow-wrap:anywhere]">{step.name}</div>
        {step.sub ? <div className="mt-0.5 text-[12px] text-r-dim">{step.sub}</div> : null}
      </div>
      <dl className="m-0 grid grid-cols-2 gap-x-3.5 gap-y-2 sm:grid-cols-4">
        <div className="min-w-0">
          <dt className="text-[11.5px] text-r-dim">Status</dt>
          <dd className={cx("mt-0.5 flex items-start gap-1.5 text-[13.5px] [overflow-wrap:anywhere]", TONE[step.state])}>
            <span className="mt-[3px] flex">
              <StationGlyph state={step.state} onDark />
            </span>
            {step.detail}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[11.5px] text-r-dim">Start</dt>
          <dd className="mt-0.5 text-[13.5px]">+{formatDuration(step.startMs)}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[11.5px] text-r-dim">Duration</dt>
          <dd className="mt-0.5 text-[13.5px]">
            {step.state === "pending" || step.state === "running" ? "waiting" : formatDuration(step.durationMs)}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[11.5px] text-r-dim">Context tokens</dt>
          <dd className="mt-0.5 text-[13.5px]">{step.tokens > 0 ? formatTokens(step.tokens) : "none"}</dd>
          <span className="mt-1.5 block h-1.5 w-full overflow-hidden rounded-full bg-r-rule" aria-hidden>
            <i className="tt-tokbar-fill block h-full rounded-full bg-teal-l" style={{ width: `${(share * 100).toFixed(1)}%` }} />
          </span>
        </div>
      </dl>
      <p className="col-span-full m-0 border-t border-r-rule pt-2.5 text-[13px] leading-normal">
        <span className="mr-2 text-orange-l">+{formatDuration(step.startMs)}</span>
        {step.summary}
      </p>
    </section>
  );
}
