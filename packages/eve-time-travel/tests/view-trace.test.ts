import { describe, expect, it } from "@effect/vitest";
import { emptySessionView, foldEvents, type ReceivedEvent, type SessionView } from "eve/events";
import { traceFromView } from "../extension/lib/view-trace";

// The fact shapes below are copied from a recorded `gated_patch` session on the showcase agent.

const SESSION = "session_view_trace";
const PROMPT = "checkout-api is burning its error budget. Propose a mitigation.";
const INTERACTION = "ix-ask-1";

type Fact = { readonly type: string; readonly data: unknown; readonly scope?: unknown };

/** One stream line per array, folded in order; positions and timestamps advance per line. */
function viewOf(lines: readonly (readonly Fact[])[]): SessionView {
  const events: ReceivedEvent[] = lines.flatMap((facts, line) =>
    facts.map((fact, index) => ({
      ...fact,
      meta: {
        position: { line, index },
        at: new Date(Date.UTC(2026, 11, 10, 12, 0, line)).toISOString(),
        endOfLine: index === facts.length - 1,
      },
    })),
  );
  return foldEvents(emptySessionView(), events);
}

const turn0 = { turnId: "turn_0" };
const run0 = { runId: "run_0", turnId: "turn_0" };
const run1 = { runId: "run_1", turnId: "turn_0" };
const patchInput = { service: "checkout-api", mitigation: "config_patch", reason: "error budget" };

const started: Fact[][] = [
  [{ type: "session.started", data: { runtime: { agentId: "showcase", agentName: "showcase", eveVersion: "1.10.0" } } }],
];
const firstTurn: Fact[][] = [
  [
    { type: "delivery.admitted", data: { deliveryId: "d1", principal: { id: "demo:v", type: "user" }, source: { channel: "channel:eve" } } },
  ],
  [
    { type: "turn.started", data: { cause: { deliveryId: "d1" }, follows: null, turnId: "turn_0" }, scope: turn0 },
    { type: "delivery.consumed", data: { deliveryId: "d1", parts: [{ kind: "text", text: PROMPT }], turnId: "turn_0" }, scope: turn0 },
  ],
  [{ type: "model.requested", data: { owner: { turnId: "turn_0" }, runId: "run_0" }, scope: run0 }],
  [{ type: "model.started", data: { attempt: 0, modelId: "showcase-fixtures/triage-script", runId: "run_0" }, scope: run0 }],
  [
    {
      type: "call.requested",
      data: { callId: "c1", capability: { kind: "tool", name: "gated_patch" }, input: patchInput, owner: { runId: "run_0" } },
      scope: run0,
    },
  ],
  [{ type: "model.settled", data: { finishReason: "tool-calls", outcome: "completed", runId: "run_0" }, scope: run0 }],
  [{ type: "call.started", data: { callId: "c1" }, scope: run0 }],
  [
    {
      type: "interaction.opened",
      data: {
        interactionId: INTERACTION,
        origin: { call: { callId: "c1", input: patchInput, name: "gated_patch" }, interactionId: INTERACTION, sessionId: "wrun_1" },
        subject: { callId: "c1" },
        request: {
          kind: "question",
          title: "Approve config_patch for checkout-api?",
          prompt: "Raise the upstream timeout.",
          display: "confirmation",
          options: [
            { id: "apply", label: "Apply mitigation", style: "primary" },
            { id: "reject", label: "Reject", style: "danger" },
          ],
        },
      },
      scope: turn0,
    },
  ],
  [{ type: "turn.paused", data: { awaiting: [{ interactionId: INTERACTION }], turnId: "turn_0" }, scope: turn0 }],
];
const answered: Fact[][] = [
  [
    {
      type: "interaction.settled",
      data: { interactionId: INTERACTION, outcome: "accepted", response: { optionId: "apply" } },
      scope: turn0,
    },
  ],
  [
    {
      type: "call.settled",
      data: { callId: "c1", outcome: "completed", output: { patchId: "patch_1", applied: true, decision: "approved" } },
      scope: run0,
    },
  ],
  [{ type: "model.requested", data: { owner: { turnId: "turn_0" }, runId: "run_1" }, scope: run1 }],
  [{ type: "model.started", data: { attempt: 0, modelId: "showcase-fixtures/triage-script", runId: "run_1" }, scope: run1 }],
  [
    {
      type: "content.completed",
      data: { kind: "text", partId: "run_1.0", phase: "reply", runId: "run_1", value: "Mitigation patch_1 applied." },
      scope: run1,
    },
  ],
  [{ type: "model.settled", data: { finishReason: "stop", outcome: "completed", runId: "run_1" }, scope: run1 }],
  [{ type: "turn.settled", data: { outcome: "completed", reply: ["run_1.0"], turnId: "turn_0" }, scope: turn0 }],
];

const meta = (second: number) => ({ sessionId: SESSION, agentName: "showcase", now: new Date(Date.UTC(2026, 11, 10, 12, 1, second)) });

describe("traceFromView", () => {
  it("titles the trace with its first prompt once the prompt arrives", () => {
    const early = traceFromView(viewOf(started), null, meta(0));
    expect(early.title).toBe(`Session ${SESSION}`);

    const later = traceFromView(viewOf([...started, ...firstTurn]), early, meta(1));
    expect(later.title).toBe(PROMPT);
    expect(later.spans.find((span) => span.kind === "session")?.label).toBe(PROMPT);
  });

  it("keeps a stored title that isn't the placeholder, such as a fork's", () => {
    const early = traceFromView(viewOf(started), null, meta(0));
    const trace = traceFromView(viewOf([...started, ...firstTurn]), { ...early, title: "Live fork of the incident" }, meta(1));
    expect(trace.title).toBe("Live fork of the incident");
  });

  it("is running mid-turn, paused while waiting for an approval, and completed once the turn settles", () => {
    const running = traceFromView(viewOf([...started, ...firstTurn.slice(0, 3)]), null, meta(0));
    expect(running.status).toBe("running");

    const paused = traceFromView(viewOf([...started, ...firstTurn]), running, meta(1));
    expect(paused.status).toBe("paused");

    const done = traceFromView(viewOf([...started, ...firstTurn, ...answered]), paused, meta(2));
    expect(done.status).toBe("completed");
    expect(done.toolCalls.map((call) => [call.name, call.status])).toEqual([["gated_patch", "completed"]]);
    expect(done.assistantReplies).toEqual(["Mitigation patch_1 applied."]);
  });

  it("goes back to running when a follow-up turn starts", () => {
    const done = traceFromView(viewOf([...started, ...firstTurn, ...answered]), null, meta(0));
    const followUp: Fact[][] = [
      [{ type: "delivery.admitted", data: { deliveryId: "d2", principal: { id: "demo:v", type: "user" }, source: { channel: "channel:eve" } } }],
      [{ type: "turn.started", data: { cause: { deliveryId: "d2" }, follows: "turn_0", turnId: "turn_1" }, scope: { turnId: "turn_1" } }],
    ];
    const next = traceFromView(viewOf([...started, ...firstTurn, ...answered, ...followUp]), done, meta(1));
    expect(next.status).toBe("running");
  });

  it("keeps the fork lineage a live fork's route stored", () => {
    const lineage = { parentSessionId: "parent", branchStepIndex: 1, createdAt: "2026-12-10T12:00:00.000Z", injectedSteering: "be brief" };
    const early = traceFromView(viewOf(started), null, meta(0));
    const trace = traceFromView(viewOf([...started, ...firstTurn, ...answered]), { ...early, fork: lineage }, meta(1));
    expect(trace.fork).toEqual(lineage);
  });
});
