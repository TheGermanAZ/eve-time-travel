"use client";

import { track } from "@vercel/analytics";
import type { ExportEvalResponse, SpanStatus } from "eve-time-travel/contracts";
import {
  SegmentedControl,
  SegmentedControlIndicator,
  SegmentedControlItem,
} from "@ui-sdk/react/segmented-control";
import { Tabs, TabsIndicator, TabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { compactTokens, formatBytes, formatDuration, formatSigned, formatTokens, shortId } from "../_lib/format";
import { CONTEXT_BUDGET_TOKENS } from "../_lib/gen-ui";
import {
  forkSentence,
  lcsAlign,
  oneLine,
  outputLines,
  type AlignedStep,
  type DiffOp,
  type Timeline,
  type TimelineStep,
} from "../_lib/timeline";
import { ribbonColor, type ForkLane } from "./fork-timeline";

export type CompareTab = "step" | "diff" | "tokens" | "eval";
export const COMPARE_TABS: readonly CompareTab[] = ["step", "diff", "tokens", "eval"];

const TAB_LABELS: Record<CompareTab, string> = { step: "Step", diff: "Diff", tokens: "Tokens", eval: "Eval" };

const CHANGE_LABEL = { identical: "same", modified: "changed", added: "added", removed: "removed" } as const;

function statusClass(status: SpanStatus): string | undefined {
  return status === "completed" ? "tt-ok" : status === "failed" ? "tt-fail" : undefined;
}

export function ForkCompare({
  base,
  lane,
  step,
  onStep,
  tab,
  onTab,
  evalSide,
  onEvalSide,
  evalQuery,
  onFork,
  forkKey,
}: {
  readonly base: Timeline;
  readonly lane: ForkLane | null;
  readonly step: number;
  readonly onStep: (stepIndex: number) => void;
  readonly tab: CompareTab;
  readonly onTab: (tab: CompareTab) => void;
  readonly evalSide: "base" | "fork";
  readonly onEvalSide: (side: "base" | "fork") => void;
  readonly evalQuery: { readonly data: ExportEvalResponse | null; readonly loading: boolean; readonly error: string | null };
  readonly onFork: () => void;
  readonly forkKey: ReactNode;
}) {
  const [onlyChanges, setOnlyChanges] = useState(false);
  const diff = lane?.diff ?? null;
  const pending = lane ? (lane.pending ?? (diff ? null : "Diffing trajectories…")) : null;
  const busy = pending ?? (tab === "eval" && evalQuery.loading ? "Generating eval…" : null);

  // On a desktop screen the comparison fills the rest of the viewport; JSON and code scroll inside it.
  const compareRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const root = compareRef.current;
    if (!root) return;
    const fit = () => {
      if (window.innerWidth <= 720) {
        root.style.removeProperty("--json-max");
        return;
      }
      const pre = root.querySelector<HTMLElement>(".tt-panel[data-selected] .tt-json, .tt-panel[data-selected] .tt-code-pane");
      const top = pre ? pre.getBoundingClientRect().top + window.scrollY : 640;
      root.style.setProperty("--json-max", `${Math.max(180, window.innerHeight - top - 32)}px`);
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [tab, lane?.id, step, evalQuery.data]);

  return (
    <section className="tt-compare" ref={compareRef} aria-label="Fork against the original" data-pending={pending ? "" : undefined}>
      <div className="tt-fork-head">
        <div>
          <h2 className="tt-dimmable">{lane ? lane.title : "No fork yet"}</h2>
          <p className="tt-dimmable">
            {lane ? (
              <>
                Branches at step {lane.lineage.branchStepIndex}, where{" "}
                <span className="tt-soft">{forkSentence(lane.lineage, diff)}</span>
                {(diff?.forkStatus ?? lane.timeline?.trace.status) === "paused" ? (
                  <>
                    {" "}
                    This live fork is waiting for an approval.{" "}
                    <a
                      className="tt-link"
                      href={`?${new URLSearchParams({ session: lane.id, trace: base.trace.sessionId, fork: lane.id, sheet: "open" })}`}
                    >
                      Answer it in its session
                    </a>
                  </>
                ) : null}
              </>
            ) : (
              <>
                Fork this run at step {step}{" "}
                <span className="tt-soft">
                  with a patched tool output, a steering message or another model. The counterfactual lands here, step by step against
                  the original.
                </span>
              </>
            )}
          </p>
        </div>
        <dl className="tt-stats tt-dimmable">
          <div className="tt-stat">
            <dt>First divergence</dt>
            <dd>{diff ? (diff.firstDivergentStep === null ? "none" : `step ${diff.firstDivergentStep}`) : "—"}</dd>
          </div>
          <div className="tt-stat">
            <dt>Token change</dt>
            <dd>{diff ? formatSigned(diff.tokenDelta) : "—"}</dd>
          </div>
          <div className="tt-stat">
            <dt>Duration change</dt>
            <dd>{diff ? formatSigned(diff.durationDeltaMs, formatDuration) : "—"}</dd>
          </div>
          <div className="tt-stat">
            <dt>{diff ? (diff.outcomeChanged ? "Outcome changed" : "Outcome unchanged") : "Outcome"}</dt>
            <dd>
              {diff && !diff.outcomeChanged ? (
                <span className={statusClass(diff.forkStatus)}>{diff.forkStatus}</span>
              ) : diff ? (
                <>
                  <span className={statusClass(diff.baseStatus)}>{diff.baseStatus}</span>
                  <svg width="14" height="10" viewBox="0 0 14 10" role="img" aria-label="to">
                    <path d="M1 5h11M8.5 1.5 12 5 8.5 8.5" fill="none" stroke="#64748d" strokeWidth="1.3" />
                  </svg>
                  <span className={statusClass(diff.forkStatus)}>{diff.forkStatus}</span>
                </>
              ) : (
                <span className={statusClass(base.trace.status)}>{base.trace.status}</span>
              )}
            </dd>
          </div>
        </dl>
      </div>

      <Tabs value={tab} onValueChange={(next) => next && onTab(next as CompareTab)}>
        <TabsList className="tt-tabs-list" aria-label="Comparison">
          {COMPARE_TABS.map((value, index) => (
            <TabsTab key={value} value={value} className="tt-tabs-tab">
              {TAB_LABELS[value]} <kbd className="tt-kbd">{index + 1}</kbd>
            </TabsTab>
          ))}
          <TabsIndicator className="tt-tabs-ink" />
          <span className="tt-tabs-aside">
            {busy ? (
              <span className="tt-busy" role="status">
                <i aria-hidden />
                {busy}
              </span>
            ) : lane?.error ? (
              <span className="tt-fail">{lane.error}</span>
            ) : null}
            {tab === "diff" && diff ? (
              <label className="tt-check">
                <input type="checkbox" checked={onlyChanges} onChange={(event) => setOnlyChanges(event.target.checked)} />
                <span>Only changes</span>
              </label>
            ) : null}
          </span>
        </TabsList>

        <TabsPanel value="step" className="tt-panel">
          <StepPanel base={base} lane={lane} step={step} onFork={onFork} forkKey={forkKey} />
        </TabsPanel>
        <TabsPanel value="diff" className="tt-panel">
          <DiffPanel lane={lane} step={step} onStep={onStep} onlyChanges={onlyChanges} onFork={onFork} />
        </TabsPanel>
        <TabsPanel value="tokens" className="tt-panel">
          <TokensPanel base={base} lane={lane} step={step} onStep={onStep} active={tab === "tokens"} />
        </TabsPanel>
        <TabsPanel value="eval" className="tt-panel">
          <EvalPanel base={base} lane={lane} side={evalSide} onSide={onEvalSide} query={evalQuery} />
        </TabsPanel>
      </Tabs>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Step: the original and the fork at the playhead, side by side
// ---------------------------------------------------------------------------

function stepSentence(item: TimelineStep): ReactNode {
  const ms = item.toolMs ?? item.modelMs;
  const how =
    item.status === "failed"
      ? `Failed after ${formatDuration(ms)}`
      : item.status === "paused"
        ? "Waiting for approval"
        : item.status === "running"
          ? "Still running"
          : item.call
            ? `Completed in ${formatDuration(ms)}`
            : `The model replied in ${formatDuration(ms)}`;
  const context = item.bytesInContext > 0 ? `; ${formatBytes(item.bytesInContext)} entered context` : "";
  return (
    <>
      Step {item.stepIndex}, {item.name}. <span className="tt-soft">{how}{context}.</span>
    </>
  );
}

function StepColumn({
  who,
  id,
  item,
  lines,
  showDiff,
  children,
  absent,
  unchanged = false,
}: {
  readonly who: string;
  readonly id: string;
  readonly item: TimelineStep | null;
  readonly lines: Array<[DiffOp, string]>;
  readonly showDiff: boolean;
  readonly children?: ReactNode;
  readonly absent: ReactNode;
  readonly unchanged?: boolean;
}) {
  return (
    <div className="tt-col">
      <div className="tt-who">
        {who} <span className="tt-mono">{shortId(id)}</span>
      </div>
      {item ? (
        <h3>
          {stepSentence(item)}
          {unchanged ? <span className="tt-soft"> Replayed unchanged.</span> : null}
        </h3>
      ) : null}
      {children}
      {item ? (
        <>
          {item.call ? (
            <p className="tt-input">
              <b>input</b> {oneLine(item.call.input)}
            </p>
          ) : null}
          {lines.length > 0 ? (
            <pre className="tt-json" tabIndex={0} aria-label={`${who} output`}>
              {lines.map(([op, line], index) => (
                <JsonLine key={index} op={showDiff ? op : "="} text={line} />
              ))}
            </pre>
          ) : (
            <div className="tt-absent">No tool ran at this step; the model answered directly.</div>
          )}
        </>
      ) : (
        <div className="tt-absent">{absent}</div>
      )}
    </div>
  );
}

function StepPanel({
  base,
  lane,
  step,
  onFork,
  forkKey,
}: {
  readonly base: Timeline;
  readonly lane: ForkLane | null;
  readonly step: number;
  readonly onFork: () => void;
  readonly forkKey: ReactNode;
}) {
  const baseStep = base.steps.find((item) => item.stepIndex === step) ?? null;
  const row: AlignedStep | null = lane?.aligned?.find((item) => item.diff.stepIndex === step) ?? null;
  const left = row ? row.base : baseStep;
  const right = row ? row.fork : null;
  const changed = row ? row.diff.status !== "identical" : false;
  const [a, b] = useMemo(() => lcsAlign(outputLines(left), outputLines(right)), [left, right]);
  const isBranch = lane !== null && step === lane.lineage.branchStepIndex;

  return (
    <div className="tt-cols tt-dimmable">
      <StepColumn
        who="Original"
        id={base.trace.sessionId}
        item={left}
        lines={a}
        showDiff={changed}
        absent="The original has no step here; the fork added it."
      />
      {lane ? (
        <StepColumn
          who="Fork"
          id={lane.id}
          item={right}
          lines={b}
          showDiff={changed}
          unchanged={row?.diff.status === "identical"}
          absent={
            lane.aligned
              ? `${row?.diff.summary ?? "The fork skips this step"}. Nothing entered context here.`
              : "The comparison appears once the diff lands."
          }
        >
          {isBranch && lane.lineage.injectedSteering ? (
            <div className="tt-steer">
              <b>Steering after the branch.</b> {lane.lineage.injectedSteering}
            </div>
          ) : null}
          {isBranch && lane.lineage.modelOverride ? (
            <div className="tt-steer">
              <b>Model from here on.</b> <span className="tt-mono">{lane.lineage.modelOverride}</span>
            </div>
          ) : null}
        </StepColumn>
      ) : (
        <div className="tt-col">
          <div className="tt-who">Fork</div>
          <h3>
            Nothing forked yet. <span className="tt-soft">A fork replays this run up to the step you pick, then changes one thing.</span>
          </h3>
          <div className="tt-absent">
            <button type="button" className="tt-link" onClick={onFork}>
              Fork at step {step}
            </button>{" "}
            {forkKey}
          </div>
        </div>
      )}
    </div>
  );
}

const JSON_KEY = /^(\s*)("(?:[^"\\]|\\.)*")(:\s?)(.*)$/;
const JSON_STRING = /^("(?:[^"\\]|\\.)*")(,?)$/;
const JSON_LITERAL = /^(-?\d[\d.eE+-]*|true|false|null)(,?)$/;

function JsonValue({ text }: { readonly text: string }) {
  const string = JSON_STRING.exec(text);
  if (string) return <><span className="s">{string[1]}</span>{string[2]}</>;
  const literal = JSON_LITERAL.exec(text);
  if (literal) return <><span className="n">{literal[1]}</span>{literal[2]}</>;
  return <>{text}</>;
}

function JsonLine({ op, text }: { readonly op: DiffOp; readonly text: string }) {
  const cls = op === "=" ? "ln" : op === "-" ? "ln del" : "ln add";
  const gutter = op === "=" ? " " : op === "-" ? "−" : "+";
  let body: ReactNode;
  if (text.startsWith("error: ")) body = <span className="e">{text}</span>;
  else {
    const key = JSON_KEY.exec(text);
    if (key) {
      body = (
        <>
          {key[1]}
          <span className="k">{key[2]}</span>
          {key[3]}
          <JsonValue text={key[4]!} />
        </>
      );
    } else {
      const indent = /^\s*/.exec(text)![0];
      body = (
        <>
          {indent}
          <JsonValue text={text.slice(indent.length)} />
        </>
      );
    }
  }
  return (
    <span className={cls}>
      <span className="g">{gutter}</span>
      {body}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Diff: every step, then the final reply word by word
// ---------------------------------------------------------------------------

function WordDiff({ base, fork }: { readonly base: string; readonly fork: string }) {
  const [a, b] = useMemo(
    () => lcsAlign(base.split(/\s+/).filter(Boolean), fork.split(/\s+/).filter(Boolean)),
    [base, fork],
  );
  const side = (words: Array<[DiffOp, string]>, Tag: "del" | "ins") =>
    words.length === 0 ? (
      <span className="tt-mute">No reply.</span>
    ) : (
      words.map(([op, word], index) => (
        <Fragment key={index}>
          {index > 0 ? " " : null}
          {op === "=" ? word : <Tag>{word}</Tag>}
        </Fragment>
      ))
    );
  return (
    <div className="tt-cols">
      <div className="tt-col">
        <div className="tt-who">Original</div>
        <p>{side(a, "del")}</p>
      </div>
      <div className="tt-col">
        <div className="tt-who">Fork</div>
        <p>{side(b, "ins")}</p>
      </div>
    </div>
  );
}

function DiffPanel({
  lane,
  step,
  onStep,
  onlyChanges,
  onFork,
}: {
  readonly lane: ForkLane | null;
  readonly step: number;
  readonly onStep: (stepIndex: number) => void;
  readonly onlyChanges: boolean;
  readonly onFork: () => void;
}) {
  const diff = lane?.diff;
  if (!lane) {
    return (
      <div className="tt-absent">
        A diff needs a fork.{" "}
        <button type="button" className="tt-link" onClick={onFork}>
          Fork at step {step}
        </button>
      </div>
    );
  }
  if (!diff) return <div className="tt-absent tt-dimmable">{lane.error ?? "The trajectory diff is on its way."}</div>;
  const rows = diff.steps.filter((entry) => !onlyChanges || entry.status !== "identical");
  return (
    <div className="tt-dimmable">
      <table className="tt-dtable">
        <colgroup>
          <col className="c-step" />
          <col />
          <col />
          <col className="c-chg" />
        </colgroup>
        <thead>
          <tr>
            <th>Step</th>
            <th>Original</th>
            <th>Fork</th>
            <th>Change</th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 ? (
            <tr>
              <td colSpan={4} className="tt-mute">
                Every step replayed unchanged.
              </td>
            </tr>
          ) : (
            rows.map((entry) => (
              <tr
                key={`${entry.stepIndex}-${entry.status}`}
                tabIndex={0}
                aria-current={entry.stepIndex === step ? "step" : undefined}
                onClick={() => onStep(entry.stepIndex)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onStep(entry.stepIndex);
                  }
                }}
              >
                <td className="tt-mono">{entry.stepIndex}</td>
                <td>
                  {entry.baseTool ? (
                    <>
                      <span className="tn">{entry.baseTool}</span>
                      <span className="pv">{entry.baseOutputPreview ?? ""}</span>
                    </>
                  ) : (
                    <span className="tn gone">not in original</span>
                  )}
                </td>
                <td>
                  {entry.forkTool ? (
                    <>
                      <span className="tn">{entry.forkTool}</span>
                      <span className="pv">{entry.forkOutputPreview ?? ""}</span>
                    </>
                  ) : (
                    <span className="tn gone">skipped</span>
                  )}
                </td>
                <td>
                  <span className={`chg${entry.status === "identical" ? " same" : ""}`}>{CHANGE_LABEL[entry.status]}</span>
                  <span className="dl">{formatSigned(entry.tokenDelta)} tok</span>
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
      <div className="tt-reply">
        <h4>Final reply</h4>
        <WordDiff base={diff.replyDiff.baseReply} fork={diff.replyDiff.forkReply} />
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tokens: what the model read before each step, original against fork
// ---------------------------------------------------------------------------

function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

function TokensPanel({
  base,
  lane,
  step,
  onStep,
  active,
}: {
  readonly base: Timeline;
  readonly lane: ForkLane | null;
  readonly step: number;
  readonly onStep: (stepIndex: number) => void;
  readonly active: boolean;
}) {
  const [hostRef, measured] = useWidth<HTMLDivElement>();
  const a = base.trace.tokenSeries;
  const b = lane?.timeline?.trace.tokenSeries ?? [];
  const W = Math.max(320, measured || 1200);
  const H = 240;
  const narrow = W < 520;
  const padL = 56;
  const padR = narrow ? 16 : 150;
  const padT = 14;
  const padB = 28;
  const indexes = [...a, ...b].map((point) => point.stepIndex);
  const nx = Math.max(1, ...indexes);
  const peak = Math.max(1, ...a.map((point) => point.inputTokens), ...b.map((point) => point.inputTokens));
  const showBudget = peak >= CONTEXT_BUDGET_TOKENS * 0.4;
  const maxY = Math.max(peak, showBudget ? CONTEXT_BUDGET_TOKENS : 0) * 1.12;
  const X = (i: number) => padL + (i / nx) * (W - padL - padR);
  const Y = (v: number) => padT + (1 - v / maxY) * (H - padT - padB);
  const path = (series: typeof a) =>
    series.map((point, k) => `${k ? "L" : "M"}${X(point.stepIndex).toFixed(1)},${Y(point.inputTokens).toFixed(1)}`).join("");
  const score = lane?.score ?? 0;
  const rgb = (c: readonly number[]) => `rgb(${c.map((v) => Math.round(v)).join(",")})`;
  const c0 = rgb(ribbonColor(score * 0.4));
  const c1 = rgb(ribbonColor(score));
  const gridStep = niceStep(maxY / 3);
  const yTicks: number[] = [];
  for (let v = 0; v <= maxY; v += gridStep) yTicks.push(v);
  const lastA = a[a.length - 1];
  const lastB = b[b.length - 1];
  let ya = lastA ? Y(lastA.inputTokens) : 0;
  let yb = lastB ? Y(lastB.inputTokens) : 0;
  if (lastA && lastB && Math.abs(ya - yb) < 16) {
    if (ya <= yb) yb = ya + 16;
    else ya = yb + 16;
  }
  const delta = lane?.diff?.tokenDelta;
  const bandW = (W - padL - padR) / nx;

  return (
    <div ref={hostRef} className="tt-dimmable">
      <p className="tt-chart-cap">
        Context tokens per step.{" "}
        <span className="tt-soft">
          Each point is what the model read before that step
          {delta === undefined
            ? "."
            : `; across the whole run the fork ${delta === 0 ? "uses the same tokens" : `uses ${formatTokens(Math.abs(delta))} ${delta < 0 ? "fewer" : "more"} tokens`}.`}
        </span>
      </p>
      {a.length === 0 ? (
        <div className="tt-absent">This run recorded no token samples yet.</div>
      ) : active || measured > 0 ? (
        <svg className="tt-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Context tokens per step, original against fork">
          <defs>
            <linearGradient id="tt-fork-gradient" x1="0" x2="1">
              <stop offset="0" stopColor={c0} />
              <stop offset="1" stopColor={c1} />
            </linearGradient>
          </defs>
          {yTicks.map((v) => (
            <g key={v}>
              <line x1={padL} x2={W - padR} y1={Y(v)} y2={Y(v)} stroke="#f0f4f9" />
              <text x={padL - 10} y={Y(v) + 4} textAnchor="end">
                {v ? compactTokens(v) : "0"}
              </text>
            </g>
          ))}
          {showBudget ? (
            <>
              <line x1={padL} x2={W - padR} y1={Y(CONTEXT_BUDGET_TOKENS)} y2={Y(CONTEXT_BUDGET_TOKENS)} stroke="#c0123c" strokeOpacity=".45" strokeDasharray="3 4" />
              <text className="lbl" x={padL + 4} y={Y(CONTEXT_BUDGET_TOKENS) - 7} style={{ fill: "#c0123c" }}>
                {compactTokens(CONTEXT_BUDGET_TOKENS)} context budget
              </text>
            </>
          ) : null}
          {Array.from({ length: nx + 1 }, (_, i) => (
            <text key={i} x={X(i)} y={H - 8} textAnchor="middle">
              {i}
            </text>
          ))}
          <line x1={X(step)} x2={X(step)} y1={padT} y2={H - padB} stroke="#533afd" strokeWidth="1" />
          {b.length > 0 ? (
            <>
              <path d={path(b)} fill="none" stroke="url(#tt-fork-gradient)" strokeWidth="3" strokeLinecap="round" />
              {b.map((point) => (
                <circle key={point.stepIndex} cx={X(point.stepIndex)} cy={Y(point.inputTokens)} r="3" fill="#fff" stroke={c1} strokeWidth="1.5" />
              ))}
            </>
          ) : null}
          <path d={path(a)} fill="none" stroke="#061b31" strokeWidth="1.25" />
          {a.map((point) => (
            <circle key={point.stepIndex} cx={X(point.stepIndex)} cy={Y(point.inputTokens)} r="2" fill="#061b31" />
          ))}
          {!narrow && lastA ? (
            <text className="lbl" x={W - padR + 16} y={ya + 4} style={{ fill: "#061b31" }}>
              Original {formatTokens(lastA.inputTokens)}
            </text>
          ) : null}
          {!narrow && lastB ? (
            <text className="lbl" x={W - padR + 16} y={yb + 4} style={{ fill: "#50617a" }}>
              Fork {formatTokens(lastB.inputTokens)}
            </text>
          ) : null}
          {base.steps.map((item) => (
            <rect
              key={item.stepIndex}
              className="hit"
              x={X(item.stepIndex) - bandW / 2}
              y={padT}
              width={bandW}
              height={H - padT - padB}
              onClick={() => onStep(item.stepIndex)}
            >
              <title>Step {item.stepIndex}</title>
            </rect>
          ))}
        </svg>
      ) : null}
    </div>
  );
}

function niceStep(raw: number): number {
  const power = 10 ** Math.floor(Math.log10(Math.max(1, raw)));
  const unit = raw / power;
  return (unit <= 1 ? 1 : unit <= 2 ? 2 : unit <= 5 ? 5 : 10) * power;
}

// ---------------------------------------------------------------------------
// Eval: the run pinned as an `eve eval`, for the original or the fork
// ---------------------------------------------------------------------------

const CODE_TOKEN = /("(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`|'(?:[^'\\]|\\.)*'|\b(?:import|from|export|default|async|await|const|return)\b)/g;

function CodeLine({ line }: { readonly line: string }) {
  if (/^\s*\/\//.test(line)) return <span className="c">{line}</span>;
  const parts = line.split(CODE_TOKEN);
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <span key={index} className={/^["'`]/.test(part) ? "s" : "kw"}>
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
  );
}

export function evalFilename(filename: string): string {
  return filename.endsWith(".eval.ts") ? filename : `${filename.replace(/\.ts$/, "")}.eval.ts`;
}

export function downloadEval(result: ExportEvalResponse): boolean {
  try {
    const url = URL.createObjectURL(new Blob([result.code], { type: "text/typescript;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = evalFilename(result.filename);
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    track("eval_exported", { action: "download", stubs: result.stubCount });
    return true;
  } catch {
    return false;
  }
}

function EvalPanel({
  base,
  lane,
  side,
  onSide,
  query,
}: {
  readonly base: Timeline;
  readonly lane: ForkLane | null;
  readonly side: "base" | "fork";
  readonly onSide: (side: "base" | "fork") => void;
  readonly query: { readonly data: ExportEvalResponse | null; readonly loading: boolean; readonly error: string | null };
}) {
  const [note, setNote] = useState<{ readonly text: string; readonly tone: "ok" | "bad" } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const codeRef = useRef<HTMLPreElement>(null);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const say = (text: string, tone: "ok" | "bad") => {
    setNote({ text, tone });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setNote(null), 2400);
  };
  const result = query.data;
  const source = side === "fork" && lane?.timeline ? lane.timeline.trace : base.trace;
  const lines = useMemo(() => (result ? result.code.split("\n") : []), [result]);

  async function copy() {
    if (!result) return;
    try {
      await navigator.clipboard.writeText(result.code);
      say("Copied", "ok");
      track("eval_exported", { action: "copy", stubs: result.stubCount });
    } catch {
      const pre = codeRef.current;
      if (pre) {
        const range = document.createRange();
        range.selectNodeContents(pre);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
      }
      say("Clipboard is blocked here; the code is selected, press Ctrl+C or Cmd+C", "bad");
    }
  }

  return (
    <div>
      <div className="tt-eval-head">
        <h3 className="tt-dimmable">
          {result ? (
            <>
              <span className="tt-mono">{evalFilename(result.filename)}</span>{" "}
              <span className="tt-soft">
                {result.stubCount} stubbed tool{result.stubCount === 1 ? "" : "s"};{" "}
                {source.status === "failed"
                  ? "the source run failed, so this test stays red until the regression is fixed"
                  : source.status === "completed"
                    ? "the source run completed, so this test pins its behaviour"
                    : `the source run is ${source.status}, so the test pins what it has so far`}
                .
              </span>
            </>
          ) : query.error ? (
            <span className="tt-fail">{query.error}</span>
          ) : (
            <span className="tt-soft">Generating the eval for {shortId(source.sessionId)}…</span>
          )}
        </h3>
        <SegmentedControl
          className="tt-seg"
          aria-label="Eval source"
          value={side}
          onValueChange={(value) => value && onSide(value as "base" | "fork")}
        >
          <SegmentedControlIndicator className="tt-seg-ink" />
          <SegmentedControlItem value="base" className="tt-seg-item">
            Original
          </SegmentedControlItem>
          <SegmentedControlItem value="fork" className="tt-seg-item" disabled={!lane?.timeline}>
            Fork
          </SegmentedControlItem>
        </SegmentedControl>
        <span className="tt-toast-line" aria-live="polite" data-tone={note?.tone}>
          {note?.text ?? ""}
        </span>
        <button type="button" className="tt-btn outline" disabled={!result} onClick={() => void copy()}>
          Copy code
        </button>
        <button
          type="button"
          className="tt-btn outline"
          disabled={!result}
          onClick={() => {
            if (!result) return;
            const ok = downloadEval(result);
            say(ok ? "Downloaded" : "Download was blocked; use Copy code instead", ok ? "ok" : "bad");
          }}
        >
          Download
        </button>
      </div>
      <pre className="tt-code-pane tt-dimmable" ref={codeRef} tabIndex={0} aria-label="Eval source">
        {lines.map((line, index) => (
          <Fragment key={index}>
            <CodeLine line={line} />
            {index < lines.length - 1 ? "\n" : null}
          </Fragment>
        ))}
      </pre>
    </div>
  );
}
