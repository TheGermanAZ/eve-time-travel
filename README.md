# eve-time-travel

**Time-travel debugging for eve agents.** Every agent session becomes a durable trace you can scrub
step by step, fork at any step with a different tool output, steering message, or model, diff
against the original trajectory, and export as a regression test for `eve eval`. You get all of it
by adding one file to your agent.

```ts
// agent/extensions/time_travel.ts
import timeTravel from "eve-time-travel";

export default timeTravel({ storage: "auto" });
```

---

## The problem

Agents fail in ways that are hard to reproduce and harder to fix:

- **Flaky tools.** An upstream returns a 503 on step 4, the agent gives up, and the next run
  succeeds. You can't tell whether the agent or the API was wrong.
- **Context bloat.** A tool dumps 700 KB of rows into the context window, and three steps later the
  model hits `context_length_exceeded`. Nothing in the final reply shows where the tokens went.
- **"Would it have worked if…?"** Would a different model, a one-line steering hint, or a smaller
  tool response have saved the run? Today you edit the prompt, re-run everything, burn tokens, and
  eyeball two transcripts side by side.
- **Fixes that don't stick.** Even once you know the fix, nothing stops the same failure from
  coming back next week.

`eve-time-travel` turns each of those into one click: **inspect → fork → diff → export eval**.

## What you get

| Capability | What it does |
| --- | --- |
| **Durable trace capture** | A hook records every turn, model step, tool call, Code Mode program, approval, and subagent call as a `TraceRecord` with spans, a per-step token series, and redacted inputs and outputs. |
| **Step waterfall + token curve** | Interactive timeline of spans plus a cumulative context-token curve. Code Mode steps show how many KB stayed inside the QuickJS VM instead of entering the context window. |
| **Counterfactual forks** | Branch from step *N*: override the tool output (JSON), inject a steering message, or swap the model (`anthropic/claude-opus-5-5`, `openai/gpt-6-luna`, `anthropic/claude-sonnet-5-5`). Run it as a cheap simulated counterfactual, or `executeLive` on a real eve session. |
| **Trajectory diff** | LCS-aligned, step-by-step diff (`identical` / `modified` / `added` / `removed`) with the first divergent step, token Δ, duration Δ, outcome change, and a word-level diff of the final reply. |
| **1-click `eve eval`** | Generates a `*.eval.ts` that stubs every tool with its recorded outcomes (flaky failures replay as `throw`s), asserts tool usage per turn, and checks grounded facts in the reply. A failed source run produces a red test that stays red until the regression is fixed. |
| **`time_travel__debugger` subagent** | Ask the agent itself to read a trace, find the root cause, and propose which step to fork and how. |
| **Redaction + retention** | `apiKey`, `token`, `secret`, `password`, and `authorization` values (case- and separator-insensitive, suffix-matched) are replaced with `[REDACTED]` before anything is written. The oldest traces beyond `maxTraces` are pruned. |

## Architecture

```mermaid
flowchart LR
  subgraph Browser["Next.js 16 showcase (apps/showcase/app)"]
    Chat["Live Agent Session<br/>useEveAgent()"]
    Inspector["Time-Travel Inspector<br/>waterfall · token curve · fork · diff · eval"]
  end

  subgraph Agent["eve agent (apps/showcase/agent)"]
    Model["AI Gateway<br/>model routing"]
    Tools["Triage tools<br/>telemetry · logs · release health"]
    CodeMode["workflow tool<br/>Code Mode · QuickJS VM"]
    Gate["gated_patch<br/>ctx.ask approval"]
    subgraph Ext["eve-time-travel extension (time_travel__*)"]
      Hook["hooks/capture<br/>span + token recorder"]
      Channel["channels/devtools<br/>/eve/v1/time-travel/*"]
      Debugger["subagents/debugger"]
      Lib["lib: store · fork · diff · eval-codegen"]
    end
  end

  Store[("Vercel Blob<br/>or local .data/")]
  Evals["evals/*.eval.ts<br/>eve eval"]

  Chat -- "/eve/v1/sessions (stream)" --> Agent
  Agent --> Model
  Model --> Tools & CodeMode & Gate & Debugger
  Hook -- "saveTrace()" --> Lib --> Store
  Inspector -- "GET traces · POST fork · GET diff · GET export-eval" --> Channel --> Lib
  Inspector -- "Ask debugger (send)" --> Chat
  Channel -- "export-eval" --> Evals
```

### HTTP routes

Every route is defined once in `eve-time-travel/contracts` (`TIME_TRAVEL_ROUTES`) and shared by the
channel and the UI:

| Method | Route | Returns |
| --- | --- | --- |
| `GET` | `/eve/v1/time-travel/traces` | `TraceListResponse`: storage mode + every trace (samples included) |
| `GET` | `/eve/v1/time-travel/traces/:id` | `TraceDetailResponse`: the trace + its forks |
| `POST` | `/eve/v1/time-travel/traces/:id/fork` | `ForkResponse` for a `ForkRequest` (`branchStepIndex`, overrides, `executeLive`) |
| `GET` | `/eve/v1/time-travel/traces/:id/diff/:forkId` | `TrajectoryDiff` |
| `GET` | `/eve/v1/time-travel/traces/:id/export-eval` | `ExportEvalResponse`: `filename`, `code`, `stubCount` |

## Built on Effect v4

The extension and the showcase run on [Effect](https://effect.website) `4.2.1`. There's no zod anywhere:
every schema is an Effect `Schema`, and storage, locking, and errors are typed Effect services.

| Effect piece | Where it's used |
| --- | --- |
| **`Schema`** | `lib/contracts.ts` defines each wire DTO (`TraceRecord`, `ForkRequest`, `TrajectoryDiff`, …) once as a schema; the exported interfaces derive from it (`interface TraceRecord extends Schema.Schema.Type<typeof TraceRecordSchema> {}`). Stored traces are decoded with `Schema.decodeUnknownEffect(TraceRecordJsonSchema)` on every read, so a corrupt or wrong-shaped file is skipped with a warning instead of reaching the UI. The devtools fork route decodes its body the same way and returns `400 invalid_fork_request` with Standard Schema issues. |
| **eve schema bridge** | `toEveSchema(schema)` = `Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(schema))`. eve validates (and applies `withDecodingDefaultKey` defaults) through Effect, infers `execute`'s input type, and sends the generated JSON Schema to the model. Used by every `defineTool`, the `gated_patch` `defineWorkflowTool`, and (as `Schema.toStandardSchemaV1(ExtensionConfigSchema)`) `defineExtension({ config })`. |
| **`Context.Service` + `Layer`** | `TraceBackend` has two implementations: `VercelBlobTraceBackendLive` and `LocalFsTraceBackendLive`. `TraceStoreService` adds redaction, sorting, and pruning on top (`TraceStoreLayer(options)` picks the backend). The showcase's `RemediationLedgerService` wraps eve session state. |
| **`ManagedRuntime`** | `lib/runtime.ts` keeps one runtime per bound `extension.config` that provides `TraceStoreService` + `SessionLockService`. Tools, the capture hook, and the devtools channel run their programs on it. `createTraceStore()` / `getTraceStore()` remain as promise facades for non-Effect callers. |
| **`Semaphore`** | `SessionLockService` gives each session a single-permit semaphore (reference-counted and dropped when idle), so concurrent hook events for one session never lose each other's trace updates. |
| **`Graph`** | `buildForkGraph(traces)` builds a `Graph.directed` fork lineage (parent → fork edges labeled with the branch step). `listForks`, `forksOf`, and `forkLineage` read it. |
| **`Schedule` + `Effect.retry`** | Blob calls retry transient failures twice with exponential backoff (`Schedule.max([Schedule.exponential("100 millis"), Schedule.recurs(2)])`). Auth, not-found, and other permanent errors aren't retried. |
| **`Config` + `Redacted`** | `BLOB_READ_WRITE_TOKEN` is read with `Config.Redacted` and only unwrapped at the SDK call. `redactValue` also replaces any `Redacted` value found in a trace, whatever its key. |
| **`Data.TaggedError`** | `TraceNotFoundError`, `InvalidSessionIdError`, `BlobStorageError`, `LocalFsStorageError`, `TraceDecodeError`, `ForkError`, `EvalCodegenError` (`lib/errors.ts`). Callers recover with `Effect.catchTag`; the channel maps them to 404/400/500 with `Match.tag`. Each has a readable `message`, which is what eve shows the model when a tool fails. |
| **`Effect.withSpan`** | Store operations (`time-travel.store.*`), Blob calls (`time-travel.blob.*`), fork, diff, diagnose, eval codegen, capture, and every devtools route run inside spans. |
| **`TextDiff`** | The UI's reply diff uses an exact word-level LCS for normal replies and Effect's bounded `TextDiff` (Myers, `maxEdits`) for very long ones. |
| **`effect/http`** | The browser client (`app/_lib/api.ts`) uses `FetchHttpClient` with browser-local response schemas. It only uses `import type` from `eve-time-travel/contracts`: the built contracts module carries Node shims that must stay out of the client bundle. |
| **`@effect/vitest`** | Tests use `it.effect` (scoped, `TestClock`, `TestConsole`), scoped temp directories via `Effect.acquireRelease`, and `Effect.flip`/`Effect.catchTag` to assert typed failures. |

Two v4 details that shaped the code:

- Effect's default `ConfigProvider` reads `process.env` once, on the first lookup in the process.
  The store reads its env vars (`BLOB_READ_WRITE_TOKEN`, `EVE_TIME_TRAVEL_DATA_DIR`,
  `EVE_TIME_TRAVEL_BLOB_ACCESS`) from a fresh snapshot each time it builds a backend.
- `"use workflow"` bodies (`gated_patch`) never run an Effect runtime or import `node:*`. They replay
  deterministically in a sandbox, so all Effect work happens in tools, hooks, and `"use step"` code.

## Vercel platform capabilities

| Platform piece | How eve-time-travel uses it |
| --- | --- |
| **eve Extension** | Ships as one npm package (`eve extension build`). The mount filename becomes the namespace (`time_travel__debugger`, `time_travel__inspect_trace`, …), so any agent adopts it with one file. Config is an Effect `Schema` with decoding defaults, passed as a Standard Schema and validated synchronously at the mount site. |
| **AI Gateway + `auto()`** | The agent's models resolve through the AI Gateway. Live forks swap `modelOverride` per branch without new credentials, and `auto()` routing lets the base agent pick a model while forks pin one for comparison. |
| **Vercel Workflow** | Turns run durably: a session paused on a `ctx.ask` approval or a crashed step resumes from its event log. The capture hook reads that same log, so traces survive restarts and include paused and approval spans. |
| **Vercel Blob** | With `BLOB_READ_WRITE_TOKEN` set, `storage: "auto"` persists traces to private blobs under `eve-time-travel/traces/` (`put`, `get`, `head`, `list`, `del`). If the store is public-only, it falls back to public access once. Transient failures retry with backoff. Locally it falls back to JSON files in `.data/time-travel/` with atomic temp-file + rename writes. The inspector shows which backend is live. |
| **Vercel OIDC** | Live forks start a real agent session, so `POST …/fork` with `executeLive` requires `vercelOidc()` (or `localDev()` in development) through `routeAuth`. |
| **Vercel Agent Runs** | Deployed sessions show up in the project's Agent Runs view. eve-time-travel adds what that view doesn't have: forking a run at a step and diffing the trajectories. |
| **Code Mode** | The `workflow` tool runs one JavaScript program in a QuickJS VM that calls tools in memory. Traces record `bytesSavedInVm` per call, and the token curve marks how much context Code Mode kept out of the window. |
| **`eve eval`** | Exported `*.eval.ts` files drop into `apps/showcase/evals/` and run with `pnpm eval`. They're deterministic because every tool is stubbed with its recorded outcomes. |

## Frontend stack

The showcase (`apps/showcase`) is a Next.js 16 app on top of the eve agent. It has the live agent
chat and the Time-Travel Inspector.

| Concern | Implementation |
| --- | --- |
| Data fetching | TanStack Query (`apps/showcase/app/_lib/queries.ts`) backed by Effect `FetchHttpClient`. Responses are decoded with Effect `Schema`. |
| Components | 13 `shadcn/ui` primitives and 10 AI Elements: `Conversation`, `Message`, `Reasoning`, `Tool`, `Confirmation`, `Suggestions`, `Checkpoint`, `Context`, `CodeBlock`, `Shimmer`. |
| Markdown | `Streamdown` with `@streamdown/code` and `@streamdown/mermaid`. |
| UI SDK | `@ui-sdk/react` `Drawer`, `Switch`, `Dialog`, `Tabs`, and `Waterfall`, plus the WebMCP `agent` bridge. |
| Generative UI | `@json-render/shadcn` renders the live Trace & Diff Briefing. Inline ```` ```json-render ```` fences in replies render the same way. Specs are validated with Effect `Schema`; the source has zero `zod` imports. |
| Analytics | `@vercel/analytics` events `scenario_run`, `trace_forked`, and `eval_exported`, plus `@vercel/speed-insights`. |

**Test totals:** 142 Vitest tests, made up of 93 extension tests in `packages/eve-time-travel` and
49 showcase tests in `apps/showcase` (frontend helpers and the offline mock model's scripts).

**Podman hosts:** if Podman lacks `policy.json`, prefix local `eve` commands with
`EVE_DOCKER_PATH=/nonexistent/docker`, for example `EVE_DOCKER_PATH=/nonexistent/docker pnpm --filter showcase exec eve info`
(also for `eve build` and `eve eval`).

## Repository layout

```text
.
├── packages/eve-time-travel/     # the extension (publishable)
│   ├── extension/
│   │   ├── extension.ts          # defineExtension + config schema
│   │   ├── hooks/capture.ts      # records spans, tool calls, token series
│   │   ├── channels/devtools.ts  # /eve/v1/time-travel/* HTTP routes
│   │   ├── subagents/debugger/   # time_travel__debugger
│   │   ├── tools/                # inspect_trace, diff_runs, synthesize_eval
│   │   └── lib/                  # contracts (Schema), store (Layers), runtime (ManagedRuntime),
│   │                             # errors, effect-schema, fork, diff, diagnose, eval-codegen
│   └── tests/                    # @effect/vitest: store, runtime, contracts, diff, eval-codegen
└── apps/showcase/                # demo: eve agent + Next.js 16 DevTools UI
    ├── agent/                    # triage agent, tools, extension mount
    ├── app/                      # App Router UI (Tailwind v4)
    └── evals/                    # eve eval suites
```

## Offline demo

Every flow works without an AI Gateway key, a Blob token, or network access:

```bash
pnpm install
pnpm demo            # or: pnpm demo --fresh, to start again from the two sample traces
```

Open <http://localhost:3101> (`PORT=<port> pnpm demo` picks another port). `pnpm demo` builds the
extension and starts the showcase with `SHOWCASE_MOCK_MODEL=1`: a scripted model
(`apps/showcase/agent/lib/mock-model.ts`) that calls the real tools, Code Mode, and `gated_patch`
exactly as each scenario asks. Traces go to `apps/showcase/.data/demo/time-travel`. Live forks run
on the same scripted model, so they cost nothing.

Walkthrough (keyboard shortcuts work when focus isn't in a text field; click the headline first):

1. **Sample run.** The page opens on *Lisbon trip planner: flaky flights API + review bloat*. The
   headline reads "This run failed at step 5 … 1 of its 1 fork finishes the job." The timeline lists
   steps 0–5 and one fork lane, *Summarized reviews instead of 1,000 raw ones* (`@3 · output +
   steering`, completed, −517.6K tok). The header shows **Traces on local disk**.
2. **Trace picker.** Click the run title in the breadcrumb. The list shows every run with its id,
   status, fork count, and a `sample` tag; **Refresh** re-reads the store. Press Esc.
3. **Playhead.** Press ← / → (or `[` / `]`): the playhead moves and the header button follows
   (**Fork at step 2**, **Fork at step 4**). The ▶ button replays the run one step at a time. ↑ / ↓
   (or `k` / `j`) switch between fork lanes.
4. **Compare tabs.** Press `1`–`4`: **Step** (original and fork output at the playhead), **Diff**
   (step table and a word diff of the final reply), **Tokens** (context curve against the 200K
   budget), **Eval** (a generated `lisbon-trip-planner-….eval.ts`; "the source run failed, so this
   test stays red"). **Download** in the Eval tab, or **Export eval** in the header, saves the file.
5. **Simulated fork.** Press `F`. The form opens at the playhead's step. Type a steering message and
   click **Run simulated fork**: a new lane appears, selected, with its diff.
6. **Live session.** Click **Live session** (top right). Click **New session** before each scenario
   so each one becomes its own run. Click **Healthy check**: two tool cards (telemetry, release
   health) complete, and the reply gives "Release verdict for checkout-api 2026.12.08-rc1: HOLD."
   with the numbers, blocker, and warnings. A **Checkpoint: steps 0–1 forkable** line ends the turn.
7. **Flaky API 503.** New session, then **Flaky API 503**: the *Querying error logs for
   payments-worker* card fails, and the reply quotes the 503 and says to fork the failed
   `query_error_logs` step. Click the **Checkpoint** line: the sheet closes and the inspector shows
   this run.
8. **Patch the failed output.** Press `F` (**Fork at step 0**), tick **Replace what
   query_error_logs returned**, and replace the JSON with a healthy result, for example
   `{"service":"payments-worker","query":null,"total":42,"returned":0,"truncated":false,"topSignatures":[{"signature":"PoolExhausted","count":30,"firstSeen":"2026-12-08T13:00:00.000Z","lastSeen":"2026-12-08T14:00:00.000Z","sampleTraceId":"t1"}],"entries":[]}`.
   Click **Run simulated fork**. Press `2`: step 0 shows the 503 against the patched output.
9. **Live fork.** Press `F` again, patch the output the same way, switch **Run** to **Live**, and
   click **Run live fork**. The lane shows *running*, then *completed* within a few seconds. The
   Diff tab's reply diff shows the fork's answer: "Error logs for payments-worker: 42 errors … Live
   fork: used the patched query_error_logs output instead of calling it."
10. **Context bloat + Code Mode.** Open the session, New session, **Context bloat + Code Mode**: a
    direct `fetch_service_telemetry` card, then a **Workflow** `code mode` card with ten `in VM`
    calls. The reply lists the top 3 hotspots and compares about 271 KB put into context by the
    direct call with about 5.5 MB kept in the QuickJS VM. Click the Checkpoint: the timeline marks
    each VM call ("Kept 1.14 MB in the VM"), and `3` shows the token curve.
11. **Approve and reject.** New session, **Gated patch**: telemetry and log cards, then an approval
    card, "Approve config_patch for checkout-api?", with the plan and the evidence. The header
    button reads **Approval needed**. Click **Apply mitigation**: the card reads "Answered: Apply
    mitigation" and the reply "Mitigation patch_… applied to checkout-api after approval." Run it
    again in a new session and click **Reject**: "Answered: Reject" and "… was not applied to
    checkout-api (rejected). No changes were made."
12. **Fork the approval live.** Click the Checkpoint, press ← until **Fork at step 0**, press `F`,
    type the steering `Prefer a rollback.`, choose **Live**, and run it. The lane shows *paused* and
    the fork header says "This live fork is waiting for an approval. **Answer it in its session**".
    Click the link: the page reloads with the fork's session open on "Approve rollback for
    checkout-api?". Click **Apply mitigation**; the reply ends "Live fork: steering applied: “Prefer
    a rollback”". Close the sheet: the lane turns *completed*.
13. **Ask the debugger.** Press `F` and click **Ask the debugger**. The session runs
    `time_travel__inspect_trace` on the run and replies with Run, Root cause, Evidence, Fix to try,
    and Verification. Offline, the scripted model runs that tool itself; with a real model key, the
    `time_travel__debugger` subagent does the analysis.
14. **Briefing.** In the session sheet, open **Trace and diff briefing** for the generated report
    of the selected run and its fork.
15. **Your runs.** Open the trace picker again: each scenario is a run (newest first, with its fork
    count), and the sample sits at the bottom.

## Run against Claude with an Anthropic key

No AI Gateway key? An Anthropic API key is enough to run every flow on real Claude models:

```bash
echo 'ANTHROPIC_API_KEY=<your key>' >> apps/showcase/.env.local
pnpm live            # http://localhost:3101; pnpm live --fresh starts again from the samples
```

`pnpm live` is `pnpm demo` without the mock: same port (`PORT` overrides), local JSON traces in
`apps/showcase/.data/live/time-travel`. `pnpm dev` picks up the key too (port 3000, traces in
`.data/time-travel`).

`apps/showcase/agent/lib/model-route.ts` picks the backend once at startup:

| Environment | Model calls |
| --- | --- |
| `SHOWCASE_MOCK_MODEL=1` or `EVE_EVALUATION=1` | The scripted mock, whatever keys are set |
| `AI_GATEWAY_API_KEY` or `VERCEL_OIDC_TOKEN` | AI Gateway, `auto()` routing between Opus and GPT-6 Luna (unchanged) |
| Only `ANTHROPIC_API_KEY` | Anthropic API directly, through eve's `anthropic()` helper |

With only the Anthropic key, the agent runs on Claude Opus 5.5 (set `SHOWCASE_ANTHROPIC_MODEL`,
for example `claude-sonnet-5-5`, to change it), and so does the `time_travel__debugger`
subagent. Compaction summarizes with the turn's model. There is no decider without the gateway, so
nothing routes to a fast model on its own; the fork form's **Model** list offers Opus 5.5,
Sonnet 5.5, and Haiku 5.5 instead of GPT-6 Luna, and a live fork runs on the model you pick there.

What changes against the offline walkthrough: the model writes its own replies, so the wording,
the order of tool calls, and the mitigation it proposes differ from the script. In **Gated patch**,
for example, it may also read `payments-worker` telemetry and propose a `scale_out` there rather
than a `config_patch` on `checkout-api`, and **Ask the debugger** delegates to the debugger
subagent instead of calling `inspect_trace` itself.

## Local quickstart

Requirements: Node 26, pnpm 12.9.0.

```bash
pnpm install

# Build the extension, then start Next.js. withEve() starts the agent alongside it.
pnpm dev
```

Open <http://localhost:3000>. The inspector seeds two sample traces on first run: a failing Lisbon
trip planner and the counterfactual fork that fixes it. You can explore forks and diffs before
running anything.

Model calls go through the AI Gateway (or straight to Anthropic with only `ANTHROPIC_API_KEY`; see
[Run against Claude](#run-against-claude-with-an-anthropic-key)). Link the project once so local
runs get gateway credentials:

```bash
cd apps/showcase
eve link
```

Useful scripts (run them from the repo root):

| Command | What it does |
| --- | --- |
| `pnpm dev` | Build the extension and run the showcase (UI + agent) |
| `pnpm demo` | The same, offline on port 3101 with the scripted mock model (see [Offline demo](#offline-demo)) |
| `pnpm live` | The same on port 3101 with a real model, for example with only `ANTHROPIC_API_KEY` (see [Run against Claude](#run-against-claude-with-an-anthropic-key)) |
| `pnpm test` | `@effect/vitest` suite for the extension (`store`, `runtime`, `contracts`, `diff`, `eval-codegen`) |
| `pnpm typecheck` | Typecheck the extension and the showcase |
| `pnpm eval` | Run `eve eval` against `apps/showcase/evals/` |
| `pnpm build` | Build the extension, the agent (`eve build`), and Next.js |
| `pnpm --filter eve-time-travel build` | Build only the extension (`eve extension build`) into `packages/eve-time-travel/dist` |
| `pnpm --filter showcase exec eve info` | Check that the agent, its tools, and the extension mount resolve |

### Configuration

```ts
// agent/extensions/time_travel.ts
import timeTravel from "eve-time-travel";

export default timeTravel({
  storage: "auto",              // "auto" | "blob" | "fs"
  blobPrefix: "eve-time-travel/",
  dataDir: ".data/time-travel", // EVE_TIME_TRAVEL_DATA_DIR overrides the default
  maxTraces: 100,               // samples are never pruned
  redactKeys: ["apiKey", "token", "secret", "password", "authorization"],
});
```

| Env var | Effect |
| --- | --- |
| `BLOB_READ_WRITE_TOKEN` | Switches `storage: "auto"` to Vercel Blob |
| `EVE_TIME_TRAVEL_BLOB_ACCESS` | `public` for public-only Blob stores (the default is `private`) |
| `EVE_TIME_TRAVEL_DATA_DIR` | Overrides the local trace directory |

## Deploy with `eve deploy`

The app and the agent deploy together as one Vercel project.

```bash
cd apps/showcase

# 1. Link (or create) the Vercel project. This also gives the AI Gateway OIDC credentials.
eve link

# 2. Durable trace storage: create a Blob store in the Vercel dashboard
#    (Storage → Create → Blob) and connect it to the project. That sets BLOB_READ_WRITE_TOKEN.

# 3. Replace placeholderAuth() in agent/channels/eve.ts with your app's auth
#    (or none() for a public demo). Until then, production browser requests get 401.

# 4. Ship it.
eve deploy
```

After the deploy, the inspector's storage badge should read **vercel blob**. Deployed sessions also
appear in **Agent Runs** in the Vercel dashboard. The devtools routes accept Vercel OIDC
(your own server code and the eve TUI) and `localDev()` during development. Put them behind your
app's auth before you expose traces publicly.

## 90-second demo script

> Target: a YouTube short or a conference lightning slot. Screen: the showcase at full width.
> Voice-over is in quotes.

| Time | On screen | Voice-over |
| --- | --- | --- |
| **0:00–0:08** | Landing view: live chat on the left, inspector on the right with the two **sample** traces. | "This is an eve agent with one extra file: eve-time-travel. Every session becomes a trace you can rewind." |
| **0:08–0:20** | Click **Run Healthy Check**. Text streams in, tool badges tick `running → completed`, and the trace appears in the selector with a **live** badge. | "A normal run: telemetry, release health, a verdict. When the turn settles, it's already captured, with tokens, durations, and every tool output." |
| **0:20–0:35** | Click **Trigger Flaky API Error**. The `query_error_logs` badge turns red. In the waterfall, the failed span is outlined; click it and the step detail shows the 503. | "Now the upstream flakes. The agent gives up. Normally you'd re-run and hope." |
| **0:35–0:50** | Click **Fork from Step 1** → the drawer opens. Paste a healthy JSON response, add the steering message "summarize the top 3 signatures", pick **Claude Opus 5.5**, and click **Create fork**. | "Instead, fork from the exact step. Override what the tool returned, add one line of steering, swap the model." |
| **0:50–1:02** | The diff modal opens on its own: **branch point** at step 1, token Δ, duration Δ, outcome `failed → completed`, and the reply diff highlighted green and red. | "Side by side: where the runs diverge, what it cost, and how the answer changed." |
| **1:02–1:12** | Select the **Context Bloat + Code Mode** trace. Hover the token curve: the direct call spikes the context, and the Code Mode step shows a green **−680 KB kept in QuickJS VM** marker. | "And context bloat: the direct call pours 700 KB into the window. Code Mode keeps it in the VM. You can see the savings per step." |
| **1:12–1:22** | Click **Export eve eval** → highlighted TypeScript with stubs for each tool. Click **Download .eval.ts**, then run `pnpm eval` in a terminal: red → (after the fix) green. | "One click turns the failure into a regression test with every tool stubbed from the real run. It stays red until it's fixed." |
| **1:22–1:30** | Click **Ask time_travel__debugger**. The chat streams a root-cause analysis that names the step to fork. | "Or just ask the debugger. eve-time-travel: rewind, fork, diff, and lock in the fix." |

## Testing

```bash
pnpm test
```

Tests use `@effect/vitest`. Store tests build a real `TraceStoreService` over a scoped `mkdtemp`
directory (`Effect.acquireRelease`, removed when the test's scope closes), so stores never share
state. Blob env vars are stubbed out so the suite never touches the network. Typed failures are
asserted with `Effect.flip` and `Effect.catchTag`. `runtime.test.ts` proves `SessionLockService`
serializes one session's work with a `Deferred` gate rather than sleeps, which matters because
`it.effect` runs on the `TestClock`. `eval-codegen.test.ts` goes beyond string
matching: it loads the generated `*.eval.ts` with fake `defineEval`/`includes` imports and runs
`test(t)` against a recording harness. That checks the stubs, the `calledTool` counts, and the
grounded-fact checks actually execute.

