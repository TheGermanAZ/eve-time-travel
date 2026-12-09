import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Unit tests for the showcase's pure client modules (generative-UI specs, tool-state mapping).
// Agent behavior is covered by `eve eval`, not here.
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL(".", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
  },
});
