#!/usr/bin/env node
/**
 * `pnpm demo`: the showcase, fully offline. Builds the extension first (the root script does
 * that), then runs `next dev` for the showcase with the scripted mock model, so every flow works
 * without an AI Gateway key, a Blob token, or network access.
 *
 * `pnpm live` (this script with `--live`): the same, on a real model. With only ANTHROPIC_API_KEY
 * (in the shell or apps/showcase/.env.local) every call goes to Claude on the Anthropic API; with
 * AI Gateway credentials the agent routes through the gateway as under `pnpm dev`.
 *
 *   pnpm demo            start on http://localhost:3101 (PORT overrides)
 *   pnpm demo --fresh    first delete the demo traces, back to the two built-in samples
 *   pnpm live [--fresh]  the same on a real model
 *
 * Traces go to apps/showcase/.data/demo/time-travel (live: .data/live/time-travel), apart from
 * `pnpm dev` and `pnpm eval` runs, so each mode opens on its own runs plus the samples.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const showcase = path.join(root, "apps", "showcase");
const live = process.argv.includes("--live");
const tag = live ? "live" : "demo";
const dataDir = path.join(".data", tag, "time-travel");
const port = Number(process.env.PORT ?? 3101);
const windows = process.platform === "win32";

if (process.argv.includes("--fresh")) {
  rmSync(path.join(showcase, dataDir), { recursive: true, force: true });
  console.log(`[${tag}] cleared ${path.join("apps", "showcase", dataDir)}`);
}

const env = { ...process.env, EVE_TIME_TRAVEL_DATA_DIR: dataDir };
if (live) {
  delete env.SHOWCASE_MOCK_MODEL;
  delete env.EVE_EVALUATION;
} else {
  env.SHOWCASE_MOCK_MODEL = "1";
}
// Local JSON traces, even if a Blob token is in the shell.
delete env.BLOB_READ_WRITE_TOKEN;

let route = "mock model";
if (live) {
  // Next.js loads apps/showcase/.env.local itself; only check which keys are there (never read values out).
  const defined = (name) =>
    Boolean(env[name]?.trim()) ||
    [".env.local", ".env"].some((file) => {
      const full = path.join(showcase, file);
      return existsSync(full) && new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=\\s*["']?[^\\s"'#]`, "m").test(readFileSync(full, "utf8"));
    });
  if (defined("AI_GATEWAY_API_KEY") || defined("VERCEL_OIDC_TOKEN")) route = "AI Gateway";
  else if (defined("ANTHROPIC_API_KEY")) route = "Claude on the Anthropic API";
  else {
    console.error(
      `[live] no model key found. Put ANTHROPIC_API_KEY (or AI_GATEWAY_API_KEY) in apps/showcase/.env.local, or run pnpm demo for the offline mock.`,
    );
    process.exit(1);
  }
}

// eve probes Docker for its sandbox. When there's no working daemon (no Docker, or Podman without
// a policy.json), point the probe at a missing binary so eve falls back to the just-bash sandbox.
if (!env.EVE_DOCKER_PATH) {
  const probe = spawnSync("docker", ["version", "--format", "{{.Server.Version}}"], { stdio: "ignore", timeout: 5000 });
  if (probe.status !== 0) {
    env.EVE_DOCKER_PATH = path.join(root, "nonexistent", "docker");
    console.log(`[${tag}] no working Docker daemon: using the just-bash sandbox`);
  }
}

const free = await new Promise((resolve) => {
  const server = createServer()
    .once("error", () => resolve(false))
    .once("listening", () => server.close(() => resolve(true)))
    .listen(port);
});
if (!free) {
  console.error(`[${tag}] port ${port} is in use. Stop whatever is on it, or run with PORT=<port> pnpm ${tag}.`);
  process.exit(1);
}

console.log(`[${tag}] ${live ? "live" : "offline"} showcase on http://localhost:${port} (${route}, traces in apps/showcase/${dataDir})`);
const child = spawn("pnpm", ["exec", "next", "dev", "-p", String(port)], {
  cwd: showcase,
  env,
  stdio: "inherit",
  shell: windows,
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
