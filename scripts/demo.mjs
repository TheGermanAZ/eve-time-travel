#!/usr/bin/env node
/**
 * `pnpm demo`: the showcase, fully offline. Builds the extension first (the root script does
 * that), then runs `next dev` for the showcase with the scripted mock model, so every flow works
 * without an AI Gateway key, a Blob token, or network access.
 *
 *   pnpm demo            start on http://localhost:3101 (PORT overrides)
 *   pnpm demo --fresh    first delete the demo traces, back to the two built-in samples
 *
 * Traces go to apps/showcase/.data/demo/time-travel, apart from `pnpm dev` and `pnpm eval` runs,
 * so the demo always opens on its own runs plus the samples.
 */
import { spawn, spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { createServer } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const showcase = path.join(root, "apps", "showcase");
const dataDir = path.join(".data", "demo", "time-travel");
const port = Number(process.env.PORT ?? 3101);
const windows = process.platform === "win32";

if (process.argv.includes("--fresh")) {
  rmSync(path.join(showcase, dataDir), { recursive: true, force: true });
  console.log(`[demo] cleared ${path.join("apps", "showcase", dataDir)}`);
}

const env = { ...process.env, SHOWCASE_MOCK_MODEL: "1", EVE_TIME_TRAVEL_DATA_DIR: dataDir };
// Offline means local JSON traces, even if a Blob token is in the shell.
delete env.BLOB_READ_WRITE_TOKEN;

// eve probes Docker for its sandbox. When there's no working daemon (no Docker, or Podman without
// a policy.json), point the probe at a missing binary so eve falls back to the just-bash sandbox.
if (!env.EVE_DOCKER_PATH) {
  const probe = spawnSync("docker", ["version", "--format", "{{.Server.Version}}"], { stdio: "ignore", timeout: 5000 });
  if (probe.status !== 0) {
    env.EVE_DOCKER_PATH = path.join(root, "nonexistent", "docker");
    console.log("[demo] no working Docker daemon: using the just-bash sandbox");
  }
}

const free = await new Promise((resolve) => {
  const server = createServer()
    .once("error", () => resolve(false))
    .once("listening", () => server.close(() => resolve(true)))
    .listen(port);
});
if (!free) {
  console.error(`[demo] port ${port} is in use. Stop whatever is on it, or run with PORT=<port> pnpm demo.`);
  process.exit(1);
}

console.log(`[demo] offline showcase on http://localhost:${port} (mock model, traces in apps/showcase/${dataDir})`);
const child = spawn("pnpm", ["exec", "next", "dev", "-p", String(port)], {
  cwd: showcase,
  env,
  stdio: "inherit",
  shell: windows,
});
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => child.kill(signal));
child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
