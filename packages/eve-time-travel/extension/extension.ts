import { Effect, Schema } from "effect";
import { defineExtension } from "eve/extension";

/** Every config key is optional at the mount site; decoding fills the defaults below. */
export const ExtensionConfigSchema = Schema.Struct({
  /**
   * `auto` uses Vercel Blob when `BLOB_READ_WRITE_TOKEN` is set and local JSON
   * files otherwise. `blob` and `fs` force one backend.
   */
  storage: Schema.Literals(["auto", "blob", "fs"])
    .annotate({ description: "Trace backend: auto (Blob when BLOB_READ_WRITE_TOKEN is set), blob, or fs." })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed("auto" as const))),
  /** Pathname prefix for trace blobs. */
  blobPrefix: Schema.String.annotate({ description: "Pathname prefix for trace blobs." }).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("eve-time-travel/")),
  ),
  /** Directory for local JSON traces. `EVE_TIME_TRAVEL_DATA_DIR` overrides the default. */
  dataDir: Schema.String.annotate({ description: "Directory for local JSON traces." }).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(".data/time-travel")),
  ),
  /** Oldest captured traces beyond this count are pruned. Sample traces are never pruned. */
  maxTraces: Schema.Int.check(Schema.isGreaterThan(0))
    .annotate({ description: "Captured traces kept before the oldest are pruned." })
    .pipe(Schema.withDecodingDefaultKey(Effect.succeed(100))),
  /** Object keys whose values are replaced with `[REDACTED]` before a trace is persisted. */
  redactKeys: Schema.Array(Schema.String)
    .annotate({ description: "Object keys whose values are redacted before a trace is persisted." })
    .pipe(
      Schema.withDecodingDefaultKey(
        Effect.succeed(["apiKey", "token", "secret", "password", "authorization"]),
      ),
    ),
});

export type ExtensionConfig = Schema.Schema.Type<typeof ExtensionConfigSchema>;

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
  config: Schema.toStandardSchemaV1(ExtensionConfigSchema),
});
