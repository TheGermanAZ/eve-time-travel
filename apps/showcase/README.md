# showcase

This is an [eve](https://eve.dev) agent bootstrapped with [`eve init`](https://eve.dev/docs/reference/cli#eve-init).

## Getting started

First, run the development server:

```bash
eve dev
```

The development TUI opens an interactive session where you can send messages to your agent.

Start by editing `agent/instructions.md` to define the agent's identity, purpose, tone, and response guidelines. Configure its model and runtime behavior in `agent/agent.ts`.

Add capabilities under `agent/`, including tools, connections, channels, skills, subagents, and schedules. eve reloads your changes as you work.

## How this showcase uses Effect v4

This app is the demo for [`eve-time-travel`](../../README.md). It uses Effect `4.2.1` with no zod:

- **Tool schemas.** `agent/lib/scenario-api.ts` (triage tools), `agent/tools/gated_patch.ts`, and
  `agent/tools/scenario_api.ts` define inputs and outputs as Effect `Schema`s and pass them to eve
  through `toEveSchema` (`agent/lib/effect-schema.ts`). Defaults such as `windowMinutes: 60` use
  `Schema.withDecodingDefaultKey`.
- **Durable workflow, deterministic body.** `gated_patch` is a `defineWorkflowTool`. Its
  `"use workflow"` body only calls `"use step"` functions and `ctx.ask`; it never runs an Effect
  runtime or imports Node APIs, because workflow bodies replay in a sandbox.
- **Typed errors.** Flaky mode throws `UpstreamUnavailableError`, a `Data.TaggedError` whose `name`
  matches the tag, so traces and generated evals still read `UpstreamUnavailableError: …`.
- **Remediation ledger.** `RemediationLedgerService` (`agent/lib/remediation-ledger.ts`) wraps the
  `defineState` ledger. The `call.settled` hook decodes the `gated_patch` outcome with a schema and
  records it with `remediationRuntime.runSync`, which keeps the write on the handler's stack where
  eve's session state is bound.
- **Browser client.** `app/_lib/api.ts` calls the devtools API with `FetchHttpClient` from
  `effect/http` and validates responses with browser-local schemas. It uses only `import type` from
  `eve-time-travel/contracts`, because the built contracts module carries Node shims.

Run these from the repository root:

| Command | What it does |
| --- | --- |
| `pnpm dev` | Build the extension and run the UI with the agent |
| `pnpm --filter showcase exec eve info` | Check that the agent, tools, and extension mount resolve |
| `pnpm --filter showcase build:eve` | Build the agent (`eve build`) |
| `pnpm --filter showcase build` | Build the Next.js app |
| `pnpm eval` | Run the offline `eve eval` suite in `evals/` |

## Learn more

To learn more about eve, explore these resources:

- [eve documentation](https://eve.dev/docs) — learn about eve's features and authoring APIs.
- [eve on GitHub](https://github.com/vercel/eve) — view the source and contribute.

## Deploy on Vercel

Deploy your agent to [Vercel](https://vercel.com) from the project root:

```bash
eve deploy
```

`eve deploy` links a Vercel project if needed and deploys the agent to production. See the [eve deployment documentation](https://eve.dev/docs/guides/deployment/vercel) for authentication, environment variables, and deployment options.
