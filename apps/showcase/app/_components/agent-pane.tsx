"use client";

import { track } from "@vercel/analytics";
import { activeTurn, activity, APPROVE_OPTION_ID, usage, type Activity } from "eve/events";
import type { EveMessage, EveMessagePart, EveToolPart, Interaction, UseEveAgentReturn } from "eve/react";
import {
  Bot,
  Brain,
  Check,
  CircleStop,
  FlaskConical,
  Layers,
  MessagesSquare,
  Plus,
  RotateCcwClock,
  SendHorizontal,
  ShieldCheck,
  Sparkles,
  TriangleExclamationPoint,
  Wrench,
  Zap,
} from "lucide-react";
import { useMemo, useState, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { Checkpoint, CheckpointIcon, CheckpointTrigger } from "@/components/ai-elements/checkpoint";
import {
  Confirmation,
  ConfirmationAccepted,
  ConfirmationAction,
  ConfirmationActions,
  ConfirmationRejected,
  ConfirmationRequest,
  ConfirmationTitle,
} from "@/components/ai-elements/confirmation";
import {
  Context,
  ContextCacheUsage,
  ContextContent,
  ContextContentBody,
  ContextContentFooter,
  ContextContentHeader,
  ContextInputUsage,
  ContextOutputUsage,
  ContextTrigger,
} from "@/components/ai-elements/context";
import {
  Conversation,
  ConversationContent,
  ConversationEmptyState,
  ConversationScrollButton,
} from "@/components/ai-elements/conversation";
import { Message, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import { Reasoning, ReasoningContent, ReasoningTrigger } from "@/components/ai-elements/reasoning";
import { Shimmer } from "@/components/ai-elements/shimmer";
import { Suggestion } from "@/components/ai-elements/suggestion";
import { Tool, ToolContent, ToolHeader, ToolInput, ToolOutput } from "@/components/ai-elements/tool";
import { Textarea } from "@/components/ui/textarea";
import { cx, shortId } from "../_lib/format";
import { CONTEXT_BUDGET_TOKENS, extractJsonRenderSpecs } from "../_lib/gen-ui";
import { mapEveToolState } from "../_lib/tool-state";
import { GenUiRenderer } from "./gen-ui-renderer";
import { Badge, Button, ErrorNote, SectionHeader, Spinner } from "./ui";

export interface Scenario {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly icon: React.ReactNode;
  readonly prompt: string;
}

export const SCENARIOS: readonly Scenario[] = [
  {
    id: "healthy-check",
    label: "Healthy check",
    hint: "checkout-api baseline",
    icon: <Check className="size-3.5" />,
    prompt:
      "[scenario:healthy-check] Run a healthy check on checkout-api: call fetch_service_telemetry and check_release_health for it, then give me the release verdict with the numbers you used.",
  },
  {
    id: "flaky-api",
    label: "Flaky API 503",
    hint: "payments-worker upstream",
    icon: <TriangleExclamationPoint className="size-3.5" />,
    prompt:
      "[scenario:flaky-api] Simulate a flaky upstream: call query_error_logs for payments-worker with flaky: true. Report the failure plainly and tell me which step I should fork in Time Travel.",
  },
  {
    id: "context-bloat",
    label: "Context bloat + Code Mode",
    hint: "QuickJS VM savings",
    icon: <Layers className="size-3.5" />,
    prompt:
      "[scenario:context-bloat] Context bloat + Code Mode compare: first call fetch_service_telemetry for edge-gateway with bloated: true directly, then use workflow (Code Mode) to fetch bloated telemetry and error logs for all five services, filter inside the program, and return only the top 3 hotspots by error rate. Compare how much context each approach used.",
  },
  {
    id: "gated-patch",
    label: "Gated patch",
    hint: "gated_patch approval",
    icon: <ShieldCheck className="size-3.5" />,
    prompt:
      "[scenario:gated-patch] checkout-api is burning its error budget. Find the cause with telemetry and logs, then propose the least risky mitigation through gated_patch and wait for my approval.",
  },
];

export function AgentPane({
  agent,
  onNewSession,
  onInspectTurn,
  briefing,
}: {
  readonly agent: UseEveAgentReturn;
  readonly onNewSession: () => void;
  /** Opens the live session's trace in the inspector, where any of the turn's steps can be forked. */
  readonly onInspectTurn?: () => void;
  /** The generative Trace and Diff Briefing for the trace on the instrument. */
  readonly briefing?: ReactNode;
}) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const [view, setView] = useState<"session" | "briefing">("session");
  const [lastScenario, setLastScenario] = useState<string | null>(null);

  const isResuming = agent.status === "resuming";
  const turn = activeTurn(agent.view);
  const current = activity(agent.view);
  const sessionId = agent.session?.sessionId;
  const sessionUsage = usage(agent.view).total;
  const usedTokens = sessionUsage.inputTokens + sessionUsage.outputTokens;

  async function submit(text: string) {
    const message = text.trim();
    if (message.length === 0 || isResuming) return;
    setSending(true);
    setLocalError(null);
    try {
      await agent.send(message);
      setDraft("");
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : String(error));
    } finally {
      setSending(false);
    }
  }

  function runScenario(scenario: Scenario) {
    track("scenario_run", { scenario: scenario.id });
    setLastScenario(scenario.id);
    setView("session");
    void submit(scenario.prompt);
  }

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submit(draft);
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void submit(draft);
    }
  }

  const errorText = localError ?? (agent.error ? agent.error.message : null);

  return (
    <section className="tt-sheet flex h-full min-h-0 flex-col overflow-hidden rounded-xl" aria-label="Live agent session">
      <SectionHeader
        icon={<Bot className="size-4" aria-hidden />}
        title="Live session"
        meta={sessionId ? shortId(sessionId) : "no session yet"}
        actions={
          <>
            <Context usedTokens={usedTokens} maxTokens={CONTEXT_BUDGET_TOKENS} usage={sessionUsage}>
              <ContextTrigger size="sm" className="h-8 gap-1.5 px-2 font-mono text-[12px]" />
              <ContextContent align="end">
                <ContextContentHeader />
                <ContextContentBody>
                  <ContextInputUsage />
                  <ContextOutputUsage />
                  <ContextCacheUsage />
                </ContextContentBody>
                <ContextContentFooter>
                  <span className="text-muted-foreground">Session cost</span>
                  <span className="font-mono">
                    {sessionUsage.costUsd !== undefined ? `$${sessionUsage.costUsd.toFixed(4)}` : "not reported"}
                  </span>
                </ContextContentFooter>
              </ContextContent>
            </Context>
            {turn ? (
              <Button
                size="sm"
                variant="danger"
                icon={<CircleStop className="size-3.5" aria-hidden />}
                onClick={() => {
                  void agent.cancel().catch((error: unknown) => setLocalError(String(error)));
                }}
              >
                Stop
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" icon={<Plus className="size-3.5" aria-hidden />} onClick={onNewSession}>
              New session
            </Button>
          </>
        }
      />

      <div className="border-b border-hair px-3 py-3">
        <h3 id="tt-scenario-label" className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-ink-muted">
          <FlaskConical className="size-3.5" aria-hidden /> Run a scenario
        </h3>
          <div
            role="group"
            aria-labelledby="tt-scenario-label"
            className="tt-well grid w-full grid-cols-2 gap-1 rounded-[10px] p-1"
          >
            {SCENARIOS.map((scenario) => {
              const pressed = lastScenario === scenario.id;
              return (
                <Suggestion
                  key={scenario.id}
                  suggestion={scenario.prompt}
                  disabled={isResuming || sending}
                  aria-pressed={pressed}
                  title={scenario.hint}
                  onClick={() => runScenario(scenario)}
                  variant="ghost"
                  className={cx(
                    "h-auto min-w-0 justify-start gap-2 rounded-[7px] border-0 px-2 py-2 text-left whitespace-normal shadow-none",
                    pressed
                      ? "bg-ink text-sheet shadow-[0_1px_2px_rgb(26_27_24/0.3)] hover:bg-ink hover:text-sheet"
                      : "bg-transparent text-ink hover:bg-sheet/70 hover:text-ink",
                  )}
                >
                  <span className="mt-0.5 self-start" aria-hidden>
                    {scenario.icon}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13.5px] leading-tight font-medium">{scenario.label}</span>
                    <span className={cx("block truncate font-mono text-[11.5px] font-normal", pressed ? "text-r-ink" : "text-ink-muted")}>
                      {scenario.hint}
                    </span>
                  </span>
                </Suggestion>
              );
            })}
          </div>
      </div>

      {briefing ? (
        <div className="flex border-b border-hair bg-stage" role="tablist" aria-label="Session views">
          <ViewTab selected={view === "session"} onSelect={() => setView("session")} icon={<MessagesSquare className="size-[15px]" aria-hidden />}>
            Conversation
          </ViewTab>
          <ViewTab selected={view === "briefing"} onSelect={() => setView("briefing")} icon={<Sparkles className="size-[15px]" aria-hidden />}>
            Trace and diff briefing
          </ViewTab>
        </div>
      ) : null}

      {view === "briefing" && briefing ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-4" role="tabpanel" aria-label="Trace and diff briefing">
          {briefing}
        </div>
      ) : (
        <Conversation className="min-h-0">
          <ConversationContent className="gap-5 px-4 py-4">
            {agent.messages.length === 0 ? (
              isResuming ? (
                <ConversationEmptyState>
                  <div className="flex items-center gap-2 font-mono text-[13px] text-ink-muted">
                    <Spinner /> Replaying session from its durable log…
                  </div>
                </ConversationEmptyState>
              ) : (
                <ConversationEmptyState
                  className="min-h-[32vh]"
                  icon={
                    <div className="tt-well flex size-14 items-center justify-center rounded-xl">
                      <Bot className="size-6 text-ink-muted" aria-hidden />
                    </div>
                  }
                  title="Start a live session"
                  description={
                    <span className="mx-auto block max-w-xs text-[13.5px] leading-relaxed text-ink-muted">
                      Pick a scenario above or type a message. Every turn becomes a durable trace you can scrub, fork,
                      diff, and export as an <span className="font-mono text-ink">eve eval</span>.
                    </span>
                  }
                />
              )
            ) : (
              agent.messages.map((message, index) => (
                <MessageBlock
                  key={message.id}
                  message={message}
                  next={agent.messages[index + 1]}
                  messages={agent.messages}
                  agent={agent}
                  disabled={isResuming}
                  onInspectTurn={onInspectTurn}
                />
              ))
            )}
          </ConversationContent>
          <ConversationScrollButton className="border-rule bg-sheet text-ink" />
        </Conversation>
      )}

      <div className="border-t border-hair bg-stage px-4 py-3">
        <ActivityStrip activity={current} status={agent.status} />
        {errorText ? (
          <div className="mb-2">
            <ErrorNote message={errorText} onRetry={localError ? () => setLocalError(null) : undefined} />
          </div>
        ) : null}
        <form onSubmit={onSubmit} className="flex items-end gap-2">
          <label htmlFor="composer" className="sr-only">
            Message the agent
          </label>
          <Textarea
            id="composer"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
            disabled={isResuming}
            rows={2}
            placeholder={
              isResuming
                ? "Catching up on this session…"
                : turn
                  ? "Steer the running turn…"
                  : "Ask the agent anything. Enter sends, Shift+Enter adds a line."
            }
            className="field-sizing-fixed min-h-[44px] flex-1 resize-none border-rule bg-white text-[14px] text-ink placeholder:text-ink-faint md:text-[14px]"
          />
          <Button
            type="submit"
            variant="primary"
            loading={sending}
            disabled={isResuming || draft.trim().length === 0}
            icon={<SendHorizontal className="size-3.5" aria-hidden />}
            className="h-[44px]"
          >
            {turn ? "Steer" : "Send"}
          </Button>
        </form>
      </div>
    </section>
  );
}

function ViewTab({
  selected,
  onSelect,
  icon,
  children,
}: {
  readonly selected: boolean;
  readonly onSelect: () => void;
  readonly icon: ReactNode;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={selected}
      data-selected={selected ? "" : undefined}
      onClick={onSelect}
      className={cx(
        "tt-tab inline-flex min-w-0 flex-1 items-center justify-center gap-1.5 border-r border-hair px-2 py-2.5 text-[13.5px] whitespace-nowrap last:border-r-0",
        selected ? "bg-sheet font-semibold text-ink" : "bg-transparent font-medium text-ink-muted hover:text-ink",
      )}
    >
      {icon}
      {children}
    </button>
  );
}

function ActivityStrip({ activity: current, status }: { readonly activity: Activity; readonly status: string }) {
  let label: React.ReactNode = null;
  switch (current.kind) {
    case "thinking":
      label = (
        <>
          <Brain className="size-3" /> thinking
        </>
      );
      break;
    case "compacting":
      label = (
        <>
          <Layers className="size-3" /> compacting context
        </>
      );
      break;
    case "calling":
      label = (
        <>
          <Wrench className="size-3" /> calling {current.names.join(", ")}
        </>
      );
      break;
    case "waiting-on-interaction":
      label = (
        <>
          <ShieldCheck className="size-3" /> waiting on you, {current.interactions.length} open
        </>
      );
      break;
    case "waiting-on-tasks":
      label = (
        <>
          <Zap className="size-3" /> waiting on {current.tasks.length} background task
          {current.tasks.length === 1 ? "" : "s"}
        </>
      );
      break;
    case "idle":
      break;
  }
  return (
    <div className="mb-2 flex h-4 items-center justify-between font-mono text-[12px] text-ink-muted">
      <span className="flex items-center gap-1.5">
        {label ? (
          <>
            <Spinner className="size-3 text-teal" />
            {label}
          </>
        ) : (
          <span>Ready</span>
        )}
      </span>
      <span>Agent {status}</span>
    </div>
  );
}

function MessageBlock({
  message,
  next,
  messages,
  agent,
  disabled,
  onInspectTurn,
}: {
  readonly message: EveMessage;
  readonly next: EveMessage | undefined;
  readonly messages: readonly EveMessage[];
  readonly agent: UseEveAgentReturn;
  readonly disabled: boolean;
  readonly onInspectTurn?: () => void;
}) {
  const turnId = message.metadata?.turnId;
  // A turn can span several assistant messages; checkpoint it once, after its last one has completed.
  const endsTurn =
    message.role === "assistant" &&
    message.metadata?.status === "complete" &&
    turnId !== undefined &&
    next?.metadata?.turnId !== turnId;
  return (
    <>
      <MessageView message={message} agent={agent} disabled={disabled} />
      {endsTurn ? <TurnCheckpoint turnId={turnId} messages={messages} onInspect={onInspectTurn} /> : null}
    </>
  );
}

function TurnCheckpoint({
  turnId,
  messages,
  onInspect,
}: {
  readonly turnId: string;
  readonly messages: readonly EveMessage[];
  readonly onInspect?: () => void;
}) {
  const steps = useMemo(() => {
    const indexes = messages
      .filter((message) => message.metadata?.turnId === turnId)
      .flatMap((message) => message.parts.map((part) => part.stepIndex))
      .filter((step): step is number => step !== undefined);
    return indexes.length > 0 ? { first: Math.min(...indexes), last: Math.max(...indexes) } : null;
  }, [messages, turnId]);
  const range = steps ? (steps.first === steps.last ? `step ${steps.first}` : `steps ${steps.first}–${steps.last}`) : "turn";
  return (
    <Checkpoint className="font-mono text-[12px] text-ink-muted">
      <CheckpointIcon className="size-3.5 text-olive" />
      <CheckpointTrigger
        size="sm"
        className="h-7 shrink-0 gap-1 px-1.5 font-mono text-[12px] text-ink-muted hover:text-ink"
        tooltip="Open this turn's trace to fork any of its steps"
        onClick={onInspect}
        disabled={!onInspect}
      >
        <RotateCcwClock className="size-3" aria-hidden /> Checkpoint: {range} forkable
      </CheckpointTrigger>
    </Checkpoint>
  );
}

function MessageView({
  message,
  agent,
  disabled,
}: {
  readonly message: EveMessage;
  readonly agent: UseEveAgentReturn;
  readonly disabled: boolean;
}) {
  const status = message.metadata?.status;
  if (message.role === "user") {
    const text = message.parts
      .map((part) => (part.type === "text" ? part.text : ""))
      .join("\n")
      .trim();
    const scenario = /^\[scenario:([a-z-]+)\]\s*/.exec(text);
    return (
      <Message from="user">
        <MessageContent
          className={cx(
            "max-w-[88%] border border-hair bg-well px-3 py-2 text-[14px] leading-relaxed text-ink group-[.is-user]:bg-well group-[.is-user]:px-3 group-[.is-user]:py-2 group-[.is-user]:text-ink",
            status === "failed" && "border-ruby",
            status === "submitted" && "opacity-70",
          )}
        >
          {scenario ? (
            <Badge className="mb-1 w-fit border-teal/50 text-teal">scenario {scenario[1]}</Badge>
          ) : null}
          <p className="whitespace-pre-wrap">{scenario ? text.slice(scenario[0].length) : text}</p>
          {status === "failed" ? <p className="mt-1 font-mono text-[12px] text-ruby">Failed to send</p> : null}
        </MessageContent>
      </Message>
    );
  }
  return (
    <Message from="assistant" className="max-w-full flex-row gap-2.5">
      <div className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md border border-hair bg-stage">
        <Bot className="size-3.5 text-ink-muted" aria-hidden />
      </div>
      <MessageContent className="min-w-0 flex-1 gap-2">
        {message.parts.map((part, index) => (
          <PartView key={partKey(part, index)} part={part} agent={agent} disabled={disabled} />
        ))}
        {message.parts.length === 0 && status === "streaming" ? (
          <Shimmer as="span" className="font-mono text-[12px]" duration={1.5}>
            working…
          </Shimmer>
        ) : null}
      </MessageContent>
    </Message>
  );
}

function partKey(part: EveMessagePart, index: number): string {
  if (part.type === "tool") return `tool:${part.callId}`;
  if (part.type === "interaction") return `ix:${part.interactionId}`;
  if ((part.type === "text" || part.type === "reasoning") && part.id) return `${part.type}:${part.id}`;
  return `${part.type}:${index}`;
}

function PartView({
  part,
  agent,
  disabled,
}: {
  readonly part: EveMessagePart;
  readonly agent: UseEveAgentReturn;
  readonly disabled: boolean;
}) {
  switch (part.type) {
    case "text":
      return <TextPart text={part.text} streaming={part.state === "streaming"} />;
    case "reasoning":
      return (
        <Reasoning
          isStreaming={part.state === "streaming"}
          defaultOpen={part.state === "streaming"}
          className="mb-0 rounded-lg border border-hair bg-stage px-2.5 py-1.5"
        >
          <ReasoningTrigger className="font-mono text-[12px] text-ink-muted hover:text-ink" />
          <ReasoningContent className="mt-2 text-[13px] leading-relaxed text-ink-muted">{part.text}</ReasoningContent>
        </Reasoning>
      );
    case "file":
      return (
        <Badge>
          file {part.filename ?? part.mediaType}
          {part.url ? (
            <a href={part.url} target="_blank" rel="noreferrer" className="underline">
              open
            </a>
          ) : null}
        </Badge>
      );
    case "tool":
      return <ToolCallView part={part} agent={agent} disabled={disabled} />;
    case "interaction":
      return <InteractionPart interaction={part} agent={agent} disabled={disabled} />;
  }
}

/** Markdown through Streamdown, with ```json-render blocks rendered as generative UI in place. */
function TextPart({ text, streaming }: { readonly text: string; readonly streaming: boolean }) {
  const segments = useMemo(() => extractJsonRenderSpecs(text), [text]);
  return (
    <div className="space-y-3 text-[14px] leading-relaxed text-ink">
      {segments.map((segment, index) => {
        const last = index === segments.length - 1;
        switch (segment.kind) {
          case "markdown":
            return (
              <MessageResponse key={index} isAnimating={streaming && last}>
                {segment.text}
              </MessageResponse>
            );
          case "spec":
            return (
              <div key={index} className="rounded-lg border border-hair bg-stage p-3">
                <GenUiRenderer spec={segment.spec} />
              </div>
            );
          case "pending":
            return (
              <Shimmer key={index} as="div" className="font-mono text-[12px]" duration={1.5}>
                Rendering generative UI…
              </Shimmer>
            );
          case "invalid":
            return (
              <details key={index} className="rounded-lg border border-ruby/40 bg-[#fbeef0] px-3 py-2 text-[13px]">
                <summary className="cursor-pointer font-mono text-[12px] text-ruby">
                  json-render block didn't validate
                </summary>
                <p className="mt-1 font-mono text-[12px] text-ruby">{segment.error}</p>
              </details>
            );
        }
      })}
    </div>
  );
}

function ToolCallView({
  part,
  agent,
  disabled,
}: {
  readonly part: EveToolPart;
  readonly agent: UseEveAgentReturn;
  readonly disabled: boolean;
}) {
  const isCodeMode = /^workflow$|code[-_ ]?mode|quickjs/i.test(part.name);
  const insideVm = part.parentCallId !== undefined;
  const isSubagent = part.kind === "agent";
  const input = part.state === "streaming" ? part.inputText : part.input;
  const settled = part.state !== "streaming";

  return (
    <div className="space-y-2">
      <Tool className="mb-0 border-hair bg-sheet">
        <ToolHeader
          className="px-2.5 py-1.5"
          title={part.label || part.name}
          type={`tool-${part.name}`}
          state={mapEveToolState(part.state)}
          statusLabel={part.state}
          icon={
            isSubagent ? (
              <Bot className="size-3.5 shrink-0 text-ink-muted" aria-hidden />
            ) : (
              <Wrench className="size-3.5 shrink-0 text-teal" aria-hidden />
            )
          }
          meta={
            <>
              {isCodeMode ? <Badge className="border-olive/50 text-olive">code mode</Badge> : null}
              {isSubagent ? <Badge className="border-rule text-ink-muted">subagent</Badge> : null}
              {insideVm ? <Badge className="border-olive/40 text-olive">in VM</Badge> : null}
            </>
          }
        />
        <ToolContent className="border-t border-hair">
          <ToolInput input={input ?? null} className="p-2.5" />
          {settled ? (
            <ToolOutput output={part.output} errorText={part.error?.message} className="p-2.5 pt-0" />
          ) : null}
        </ToolContent>
      </Tool>
      {part.interaction ? <InteractionPart interaction={part.interaction} agent={agent} disabled={disabled} /> : null}
    </div>
  );
}

/** Approvals (like gated_patch's `ctx.ask`) render as an AI Elements Confirmation; everything else as a question. */
function InteractionPart({
  interaction,
  agent,
  disabled,
}: {
  readonly interaction: Interaction;
  readonly agent: UseEveAgentReturn;
  readonly disabled: boolean;
}) {
  if (interaction.request.kind === "approval") {
    return <ApprovalView interaction={interaction} agent={agent} disabled={disabled} />;
  }
  return <InteractionView interaction={interaction} agent={agent} disabled={disabled} />;
}

const isApproveOption = (id: string) => id === APPROVE_OPTION_ID || /approve|accept|yes/i.test(id);
const isDenyOption = (id: string) => /deny|reject|decline/i.test(id);

function ApprovalView({
  interaction,
  agent,
  disabled,
}: {
  readonly interaction: Interaction;
  readonly agent: UseEveAgentReturn;
  readonly disabled: boolean;
}) {
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { request } = interaction;
  const settled = interaction.status === "settled";
  const answered = interaction.answer?.optionId;
  const options =
    request.options && request.options.length > 0
      ? request.options
      : [
          { id: APPROVE_OPTION_ID, label: "Approve" },
          { id: "deny", label: "Deny" },
        ];

  const approval = settled
    ? { id: interaction.interactionId, approved: answered !== undefined && isApproveOption(answered) }
    : { id: interaction.interactionId };
  const state = settled ? (approval.approved ? "approval-responded" : "output-denied") : "approval-requested";

  async function respond(optionId: string) {
    setSubmitting(optionId);
    setError(null);
    try {
      await agent.respond([{ interactionId: interaction.interactionId, optionId }]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(null);
    }
  }

  return (
    <Confirmation
      approval={approval}
      state={state}
      className={cx(
        "border px-3 py-2.5",
        settled ? "border-hair bg-stage" : "border-orange/60 bg-[#fbf1ea]",
      )}
    >
      <div className="col-span-2 flex items-center gap-1.5 font-mono text-[12px] font-semibold text-orange-t">
        <ShieldCheck className="size-3" />
        {request.title ?? "Approval required (ctx.ask)"}
        {!settled && interaction.answer !== undefined ? (
          <span className="ml-auto flex items-center gap-1 font-normal text-ink-muted">
            <Spinner className="size-3" /> answer submitted
          </span>
        ) : null}
      </div>
      <ConfirmationTitle className="col-span-2 whitespace-pre-wrap text-[14px] leading-relaxed text-ink">
        {request.prompt}
      </ConfirmationTitle>
      {interaction.call ? (
        <div className="col-span-2 truncate font-mono text-[12px] text-ink-muted">About call {interaction.call.name}</div>
      ) : null}
      <ConfirmationRequest>
        <p className="col-span-2 text-[12.5px] text-ink-muted">The turn is paused until you answer.</p>
      </ConfirmationRequest>
      <ConfirmationAccepted>
        <p className="col-span-2 flex items-center gap-1.5 font-mono text-[12.5px] text-teal">
          <Check className="size-3.5" aria-hidden /> Approved{answered ? `: ${answered}` : ""}
        </p>
      </ConfirmationAccepted>
      <ConfirmationRejected>
        <p className="col-span-2 flex items-center gap-1.5 font-mono text-[12.5px] text-ruby">
          <TriangleExclamationPoint className="size-3.5" /> {interaction.outcome ?? "Rejected"}
          {answered ? `: ${answered}` : ""}
        </p>
      </ConfirmationRejected>
      <ConfirmationActions className="col-span-2">
        {options.map((option) => (
          <ConfirmationAction
            key={option.id}
            variant={isDenyOption(option.id) ? "outline" : isApproveOption(option.id) ? "default" : "secondary"}
            disabled={disabled || submitting !== null}
            title={option.description}
            onClick={() => void respond(option.id)}
            className="h-8 px-3 text-[13px]"
          >
            {submitting === option.id ? <Spinner className="size-3" /> : null}
            {option.label}
          </ConfirmationAction>
        ))}
      </ConfirmationActions>
      {error ? <p className="col-span-2 font-mono text-[12px] text-ruby">{error}</p> : null}
    </Confirmation>
  );
}

function InteractionView({
  interaction,
  agent,
  disabled,
}: {
  readonly interaction: Interaction;
  readonly agent: UseEveAgentReturn;
  readonly disabled: boolean;
}) {
  const [freeform, setFreeform] = useState("");
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { request } = interaction;
  const settled = interaction.status === "settled";
  const pendingAnswer = !settled && interaction.answer !== undefined;

  const options = request.options ?? [];

  async function answer(value: { optionId?: string; text?: string }, key: string) {
    setSubmitting(key);
    setError(null);
    try {
      await agent.respond([{ interactionId: interaction.interactionId, ...value }]);
      setFreeform("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(null);
    }
  }

  if (request.kind === "sign-in") {
    const signIn = request.signIn;
    return (
      <div className="rounded-lg border border-orange/60 bg-[#fbf1ea] px-3 py-2 text-[13px]">
        <div className="font-semibold text-ink">Sign in to {signIn?.displayName ?? signIn?.name ?? "continue"}</div>
        <p className="mt-1 text-ink-muted">{signIn?.instructions ?? request.prompt}</p>
        {signIn?.userCode ? <code className="mt-1 block font-mono text-ink">{signIn.userCode}</code> : null}
        {signIn?.url && !settled ? (
          <a
            href={signIn.url}
            target="_blank"
            rel="noreferrer"
            className="mt-2 inline-flex h-8 items-center rounded-lg border border-ink bg-ink px-3 font-semibold text-sheet hover:bg-[#2e2f2a]"
          >
            Open sign-in
          </a>
        ) : null}
        {settled ? <div className="mt-1 font-mono text-[12px] text-ink-muted">{interaction.outcome}</div> : null}
      </div>
    );
  }

  return (
    <fieldset
      disabled={disabled || settled}
      className={cx(
        "rounded-md border px-3 py-2.5",
        settled ? "border-hair bg-stage" : "border-orange/60 bg-[#fbf1ea]",
      )}
    >
      <legend className="sr-only">{request.kind === "approval" ? "Approval required" : "Question"}</legend>
      <div className="flex items-center gap-1.5 font-mono text-[12px] font-semibold text-orange-t">
        <ShieldCheck className="size-3" />
        {request.title ?? (request.kind === "approval" ? "Approval required (ctx.ask)" : "Question (ctx.ask)")}
        {settled ? (
          <span className="ml-auto font-normal text-ink-muted">
            {interaction.outcome ?? "settled"}
            {interaction.answer?.optionId ? `: ${interaction.answer.optionId}` : ""}
          </span>
        ) : pendingAnswer ? (
          <span className="ml-auto flex items-center gap-1 font-normal text-ink-muted">
            <Spinner className="size-3" /> answer submitted
          </span>
        ) : null}
      </div>
      <p className="mt-1.5 whitespace-pre-wrap text-[14px] leading-relaxed text-ink">{request.prompt}</p>
      {interaction.call ? (
        <div className="mt-1 truncate font-mono text-[12px] text-ink-muted">
          About call {interaction.call.name}
        </div>
      ) : null}
      {!settled ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {options.map((option) => (
            <Button
              key={option.id}
              size="sm"
              variant={
                option.style === "danger" || /deny|reject|decline/i.test(option.id)
                  ? "danger"
                  : option.style === "primary" || /approve|accept|yes/i.test(option.id)
                    ? "primary"
                    : "secondary"
              }
              loading={submitting === option.id}
              disabled={submitting !== null}
              onClick={() => void answer({ optionId: option.id }, option.id)}
              title={option.description}
            >
              {option.label}
            </Button>
          ))}
        </div>
      ) : null}
      {!settled && (request.allowFreeform || options.length === 0) ? (
        <form
          className="mt-2 flex gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            if (freeform.trim()) void answer({ text: freeform.trim() }, "__text");
          }}
        >
          <input
            value={freeform}
            onChange={(event) => setFreeform(event.target.value)}
            placeholder="Type an answer…"
            aria-label="Free-text answer"
            className="h-8 flex-1 rounded-md border border-rule bg-white px-2 text-[13px] text-ink"
          />
          <Button size="sm" type="submit" loading={submitting === "__text"} disabled={!freeform.trim() || submitting !== null}>
            Answer
          </Button>
        </form>
      ) : null}
      {error ? <p className="mt-1.5 font-mono text-[12px] text-ruby">{error}</p> : null}
    </fieldset>
  );
}
