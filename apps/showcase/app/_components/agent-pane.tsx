"use client";

import { activeTurn, activity, type Activity } from "eve/events";
import type { EveMessage, EveMessagePart, EveToolPart, Interaction, UseEveAgentReturn } from "eve/react";
import {
  Bot,
  Brain,
  Check,
  ChevronRight,
  CircleStop,
  FlaskConical,
  Layers,
  Plus,
  SendHorizontal,
  ShieldCheck,
  TriangleExclamationPoint,
  Wrench,
  Zap,
} from "lucide-react";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { cx, previewJson, prettyJson } from "../_lib/format";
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
    label: "Run Healthy Check",
    hint: "checkout-api · baseline trace",
    icon: <Check className="size-3.5" />,
    prompt:
      "[scenario:healthy-check] Run a healthy check on checkout-api: call fetch_service_telemetry and check_release_health for it, then give me the release verdict with the numbers you used.",
  },
  {
    id: "flaky-api",
    label: "Trigger Flaky API Error",
    hint: "payments-worker · upstream 503",
    icon: <TriangleExclamationPoint className="size-3.5" />,
    prompt:
      "[scenario:flaky-api] Simulate a flaky upstream: call query_error_logs for payments-worker with flaky: true. Report the failure plainly and tell me which step I should fork in Time Travel.",
  },
  {
    id: "context-bloat",
    label: "Trigger Context Bloat + Code Mode Compare",
    hint: "5 services · QuickJS VM savings",
    icon: <Layers className="size-3.5" />,
    prompt:
      "[scenario:context-bloat] Context bloat + Code Mode compare: first call fetch_service_telemetry for edge-gateway with bloated: true directly, then use workflow (Code Mode) to fetch bloated telemetry and error logs for all five services, filter inside the program, and return only the top 3 hotspots by error rate. Compare how much context each approach used.",
  },
  {
    id: "gated-patch",
    label: "Propose Gated Patch",
    hint: "gated_patch · ctx.ask approval",
    icon: <ShieldCheck className="size-3.5" />,
    prompt:
      "[scenario:gated-patch] checkout-api is burning its error budget. Find the cause with telemetry and logs, then propose the least risky mitigation through gated_patch and wait for my approval.",
  },
];

export function AgentPane({
  agent,
  onNewSession,
}: {
  readonly agent: UseEveAgentReturn;
  readonly onNewSession: () => void;
}) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const isResuming = agent.status === "resuming";
  const turn = activeTurn(agent.view);
  const current = activity(agent.view);
  const sessionId = agent.session?.sessionId;

  // Keep the newest output in view while the turn streams.
  const lastMessage = agent.messages.at(-1);
  const lastPartCount = lastMessage?.parts.length ?? 0;
  const lastText = lastMessage?.parts.at(-1);
  const lastTextLength = lastText && "text" in lastText ? lastText.text.length : 0;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
    if (nearBottom) el.scrollTop = el.scrollHeight;
  }, [agent.messages.length, lastPartCount, lastTextLength]);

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
    <section className="flex h-full min-h-0 flex-col bg-surface" aria-label="Live agent session">
      <SectionHeader
        icon={<Bot className="size-4" />}
        title="Live Agent Session"
        meta={sessionId ? `session ${sessionId}` : "no session yet"}
        actions={
          <>
            {turn ? (
              <Button
                size="sm"
                variant="danger"
                icon={<CircleStop className="size-3.5" />}
                onClick={() => {
                  void agent.cancel().catch((error: unknown) => setLocalError(String(error)));
                }}
              >
                Stop
              </Button>
            ) : null}
            <Button size="sm" variant="ghost" icon={<Plus className="size-3.5" />} onClick={onNewSession}>
              New session
            </Button>
          </>
        }
      />

      <div className="border-b border-hairline px-4 py-3">
        <div className="mb-2 flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-ink-faint">
          <FlaskConical className="size-3" /> Scenario triggers
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {SCENARIOS.map((scenario) => (
            <button
              key={scenario.id}
              type="button"
              disabled={isResuming || sending}
              onClick={() => void submit(scenario.prompt)}
              className={cx(
                "group flex min-w-0 items-start gap-2 rounded-md border border-hairline bg-canvas px-2.5 py-2 text-left transition-colors",
                "hover:border-hairline-strong hover:bg-raised disabled:cursor-not-allowed disabled:opacity-45",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70",
              )}
            >
              <span className="mt-0.5 text-ink-muted group-hover:text-ink">{scenario.icon}</span>
              <span className="min-w-0">
                <span className="block truncate text-xs font-medium text-ink">{scenario.label}</span>
                <span className="block truncate font-mono text-[10px] text-ink-faint">{scenario.hint}</span>
              </span>
            </button>
          ))}
        </div>
      </div>

      <div ref={scrollRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4" aria-live="polite">
        {agent.messages.length === 0 ? (
          <EmptyChat resuming={isResuming} />
        ) : (
          agent.messages.map((message) => (
            <MessageView key={message.id} message={message} agent={agent} disabled={isResuming} />
          ))
        )}
      </div>

      <div className="border-t border-hairline px-4 py-3">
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
          <textarea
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
                  : "Ask the agent anything · Enter to send, Shift+Enter for a newline"
            }
            className="min-h-[44px] flex-1 resize-none rounded-md border border-hairline-strong bg-canvas px-3 py-2 text-[13px] text-ink placeholder:text-ink-faint focus:border-zinc-500 focus:outline-none disabled:opacity-50"
          />
          <Button
            type="submit"
            variant="primary"
            loading={sending}
            disabled={isResuming || draft.trim().length === 0}
            icon={<SendHorizontal className="size-3.5" />}
            className="h-[44px]"
          >
            {turn ? "Steer" : "Send"}
          </Button>
        </form>
      </div>
    </section>
  );
}

function EmptyChat({ resuming }: { readonly resuming: boolean }) {
  if (resuming) {
    return (
      <div className="flex h-full items-center justify-center gap-2 font-mono text-xs text-ink-faint">
        <Spinner /> Replaying session from its durable log…
      </div>
    );
  }
  return (
    <div className="flex h-full flex-col items-center justify-center px-6 text-center">
      <div className="grid-backdrop mb-4 flex size-14 items-center justify-center rounded-xl border border-hairline">
        <Bot className="size-6 text-ink-muted" />
      </div>
      <p className="text-sm font-medium text-ink">Start a live session</p>
      <p className="mt-1 max-w-xs text-xs leading-relaxed text-ink-faint">
        Pick a scenario above or type a message. Every turn is captured as a durable trace you can scrub, fork,
        diff, and export as an <span className="font-mono text-ink-muted">eve eval</span>.
      </p>
    </div>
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
          <ShieldCheck className="size-3" /> waiting on you · {current.interactions.length} open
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
    <div className="mb-2 flex h-4 items-center justify-between font-mono text-[10px] uppercase tracking-wider text-ink-faint">
      <span className="flex items-center gap-1.5">
        {label ? (
          <>
            <Spinner className="size-3 text-accent" />
            {label}
          </>
        ) : (
          <span>ready</span>
        )}
      </span>
      <span>status · {status}</span>
    </div>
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
  const isUser = message.role === "user";
  const status = message.metadata?.status;
  if (isUser) {
    const text = message.parts
      .map((part) => (part.type === "text" ? part.text : ""))
      .join("\n")
      .trim();
    const scenario = /^\[scenario:([a-z-]+)\]\s*/.exec(text);
    return (
      <div className="flex justify-end">
        <div
          className={cx(
            "max-w-[88%] rounded-lg border border-hairline-strong bg-raised px-3 py-2 text-[13px] leading-relaxed",
            status === "failed" && "border-rose-900",
            status === "submitted" && "opacity-70",
          )}
        >
          {scenario ? (
            <Badge className="mb-1 border-accent/40 text-sky-300">scenario · {scenario[1]}</Badge>
          ) : null}
          <p className="whitespace-pre-wrap">{scenario ? text.slice(scenario[0].length) : text}</p>
          {status === "failed" ? <p className="mt-1 font-mono text-[10px] text-rose-300">failed to send</p> : null}
        </div>
      </div>
    );
  }
  return (
    <div className="flex gap-2.5">
      <div className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md border border-hairline bg-canvas">
        <Bot className="size-3.5 text-ink-muted" />
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        {message.parts.map((part, index) => (
          <PartView key={partKey(part, index)} part={part} agent={agent} disabled={disabled} />
        ))}
        {message.parts.length === 0 && status === "streaming" ? (
          <div className="flex items-center gap-2 font-mono text-[11px] text-ink-faint">
            <Spinner /> working…
          </div>
        ) : null}
      </div>
    </div>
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
      return (
        <p
          className={cx(
            "whitespace-pre-wrap text-[13px] leading-relaxed text-ink",
            part.state === "streaming" && "streaming-caret",
          )}
        >
          {part.text}
        </p>
      );
    case "reasoning":
      return <ReasoningView text={part.text} streaming={part.state === "streaming"} />;
    case "file":
      return (
        <Badge>
          file · {part.filename ?? part.mediaType}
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
      return <InteractionView interaction={part} agent={agent} disabled={disabled} />;
  }
}

function ReasoningView({ text, streaming }: { readonly text: string; readonly streaming: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-md border border-violet-500/20 bg-violet-500/[0.04]">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center gap-1.5 px-2.5 py-1.5 font-mono text-[10px] uppercase tracking-wider text-violet-300"
      >
        <ChevronRight className={cx("size-3 transition-transform", open && "rotate-90")} />
        <Brain className="size-3" /> reasoning
        {streaming ? <Spinner className="size-3 text-violet-300" /> : null}
        <span className="ml-auto normal-case tracking-normal text-ink-faint">{text.length} chars</span>
      </button>
      {open ? (
        <p className="whitespace-pre-wrap border-t border-violet-500/20 px-2.5 py-2 text-xs leading-relaxed text-ink-muted">
          {text}
        </p>
      ) : null}
    </div>
  );
}

const CALL_STATE_TONE: Record<string, string> = {
  streaming: "text-sky-300",
  requested: "text-sky-300",
  running: "text-sky-300",
  approval: "text-fuchsia-300",
  blocked: "text-amber-300",
  completed: "text-emerald-300",
  failed: "text-rose-300",
  rejected: "text-rose-300",
  cancelled: "text-ink-faint",
};

function ToolCallView({
  part,
  agent,
  disabled,
}: {
  readonly part: EveToolPart;
  readonly agent: UseEveAgentReturn;
  readonly disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const running = part.state === "streaming" || part.state === "requested" || part.state === "running";
  const isCodeMode = /^workflow$|code[-_ ]?mode|quickjs/i.test(part.name);
  const insideVm = part.parentCallId !== undefined;
  const isSubagent = part.kind === "agent";
  const input = part.state === "streaming" ? part.inputText : part.input;

  return (
    <div className="space-y-2">
      <div className="rounded-md border border-hairline bg-canvas">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="flex w-full min-w-0 items-center gap-2 px-2.5 py-1.5 text-left"
        >
          <ChevronRight className={cx("size-3 shrink-0 text-ink-faint transition-transform", open && "rotate-90")} />
          {isSubagent ? <Bot className="size-3.5 shrink-0 text-cyan-300" /> : <Wrench className="size-3.5 shrink-0 text-sky-300" />}
          <span className="truncate font-mono text-xs text-ink">{part.label || part.name}</span>
          {isCodeMode ? <Badge className="border-emerald-500/40 text-emerald-300">code-mode</Badge> : null}
          {isSubagent ? <Badge className="border-cyan-400/40 text-cyan-300">subagent</Badge> : null}
          {insideVm ? <Badge className="border-emerald-500/30 text-emerald-400/80">in vm</Badge> : null}
          <span className={cx("ml-auto flex shrink-0 items-center gap-1 font-mono text-[10px]", CALL_STATE_TONE[part.state])}>
            {running ? <Spinner className="size-3" /> : null}
            {part.state}
          </span>
        </button>
        {open ? (
          <div className="space-y-2 border-t border-hairline px-2.5 py-2 font-mono text-[11px]">
            <JsonBlock label="input" value={input} />
            {part.state !== "streaming" && part.output !== undefined ? <JsonBlock label="output" value={part.output} /> : null}
            {part.state !== "streaming" && part.error ? (
              <div className="text-rose-300">error · {part.error.message}</div>
            ) : null}
          </div>
        ) : part.state !== "streaming" && part.output !== undefined ? (
          <div className="truncate border-t border-hairline px-2.5 py-1 font-mono text-[10px] text-ink-faint">
            → {previewJson(part.output, 140)}
          </div>
        ) : null}
      </div>
      {part.interaction ? <InteractionView interaction={part.interaction} agent={agent} disabled={disabled} /> : null}
    </div>
  );
}

function JsonBlock({ label, value }: { readonly label: string; readonly value: unknown }) {
  const text = typeof value === "string" ? value : prettyJson(value);
  return (
    <div>
      <div className="mb-0.5 text-[10px] uppercase tracking-wider text-ink-faint">{label}</div>
      <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-surface p-2 text-ink-muted">
        {text || "—"}
      </pre>
    </div>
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
      <div className="rounded-md border border-amber-500/30 bg-amber-500/[0.05] px-3 py-2 text-xs">
        <div className="font-medium text-amber-200">Sign in to {signIn?.displayName ?? signIn?.name ?? "continue"}</div>
        <p className="mt-1 text-ink-muted">{signIn?.instructions ?? request.prompt}</p>
        {signIn?.userCode ? <code className="mt-1 block font-mono text-amber-100">{signIn.userCode}</code> : null}
        {signIn?.url && !settled ? (
          <a
            href={signIn.url}
            target="_blank"
            rel="noreferrer"
            className="mt-2 inline-flex h-7 items-center rounded-md border border-amber-500/40 px-2.5 text-amber-100 hover:bg-amber-500/10"
          >
            Open sign-in
          </a>
        ) : null}
        {settled ? <div className="mt-1 font-mono text-[10px] text-ink-faint">{interaction.outcome}</div> : null}
      </div>
    );
  }

  return (
    <fieldset
      disabled={disabled || settled}
      className={cx(
        "rounded-md border px-3 py-2.5",
        settled ? "border-hairline bg-canvas" : "border-fuchsia-500/40 bg-fuchsia-500/[0.05]",
      )}
    >
      <legend className="sr-only">{request.kind === "approval" ? "Approval required" : "Question"}</legend>
      <div className="flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-wider text-fuchsia-300">
        <ShieldCheck className="size-3" />
        {request.title ?? (request.kind === "approval" ? "Approval required · ctx.ask" : "Question · ctx.ask")}
        {settled ? (
          <span className="ml-auto text-ink-faint">
            {interaction.outcome ?? "settled"}
            {interaction.answer?.optionId ? ` · ${interaction.answer.optionId}` : ""}
          </span>
        ) : pendingAnswer ? (
          <span className="ml-auto flex items-center gap-1 text-ink-faint">
            <Spinner className="size-3" /> answer submitted
          </span>
        ) : null}
      </div>
      <p className="mt-1.5 whitespace-pre-wrap text-[13px] leading-relaxed text-ink">{request.prompt}</p>
      {interaction.call ? (
        <div className="mt-1 truncate font-mono text-[10px] text-ink-faint">
          about call · {interaction.call.name}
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
            className="h-7 flex-1 rounded-md border border-hairline-strong bg-canvas px-2 text-xs focus:border-zinc-500 focus:outline-none"
          />
          <Button size="sm" type="submit" loading={submitting === "__text"} disabled={!freeform.trim() || submitting !== null}>
            Answer
          </Button>
        </form>
      ) : null}
      {error ? <p className="mt-1.5 font-mono text-[10px] text-rose-300">{error}</p> : null}
    </fieldset>
  );
}
