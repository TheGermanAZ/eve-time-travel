import { defineExtension } from "eve/extension";
import { z } from "zod";

/**
 * `@eve/time-travel`: durable trace capture, counterfactual step forking,
 * trajectory diffing, and eval codegen for any eve agent.
 *
 * Mount it with `agent/extensions/time_travel.ts`:
 *
 * ```ts
 * import timeTravel from "eve-time-travel";
 * export default timeTravel({});
 * ```
 */
export default defineExtension({
  config: z.object({
    /**
     * `auto` uses Vercel Blob when `BLOB_READ_WRITE_TOKEN` is set and local JSON
     * files otherwise. `blob` and `fs` force one backend.
     */
    storage: z.enum(["auto", "blob", "fs"]).default("auto"),
    /** Pathname prefix for trace blobs. */
    blobPrefix: z.string().default("eve-time-travel/"),
    /** Directory for local JSON traces. `EVE_TIME_TRAVEL_DATA_DIR` overrides the default. */
    dataDir: z.string().default(".data/time-travel"),
    /** Oldest captured traces beyond this count are pruned. Sample traces are never pruned. */
    maxTraces: z.number().int().positive().default(100),
    /** Object keys whose values are replaced with `[REDACTED]` before a trace is persisted. */
    redactKeys: z
      .array(z.string())
      .default(["apiKey", "token", "secret", "password", "authorization"]),
  }),
});
