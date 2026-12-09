import { describe, expect, it } from "@effect/vitest";
import { Effect, Result, Schema } from "effect";
import { ExtensionConfigSchema } from "../extension/extension";
import { ForkRequestSchema, TraceRecordJsonSchema, TraceRecordSchema } from "../extension/lib/contracts";
import { diffTracesEffect } from "../extension/lib/diff";
import { toEveSchema } from "../extension/lib/effect-schema";
import { generateEvalEffect } from "../extension/lib/eval-codegen";
import { buildCounterfactualForkEffect } from "../extension/lib/fork";
import { SAMPLE_TRACES } from "../extension/lib/store";
import { makeTrace } from "./fixtures";

describe("ForkRequestSchema", () => {
  const decode = Schema.decodeUnknownResult(ForkRequestSchema);

  it("accepts a valid request and strips unknown keys", () => {
    const result = decode({ branchStepIndex: 2, overrideToolOutput: { ok: true }, executeLive: false, extra: 1 });
    expect(Result.isSuccess(result)).toBe(true);
    expect(Result.getOrThrow(result)).toEqual({ branchStepIndex: 2, overrideToolOutput: { ok: true }, executeLive: false });
  });

  it.each([
    ["a missing body", undefined],
    ["a negative step", { branchStepIndex: -1 }],
    ["a fractional step", { branchStepIndex: 1.5 }],
    ["an empty tool name", { branchStepIndex: 0, overrideToolName: "" }],
    ["an over-long title", { branchStepIndex: 0, title: "x".repeat(201) }],
  ])("rejects %s", (_label, body) => {
    expect(Result.isFailure(decode(body))).toBe(true);
  });
});

describe("TraceRecordSchema", () => {
  it.effect("round-trips every sample trace through its JSON codec unchanged", () =>
    Effect.gen(function* () {
      for (const sample of SAMPLE_TRACES) {
        const decoded = yield* Schema.decodeUnknownEffect(TraceRecordJsonSchema)(JSON.stringify(sample));
        expect(decoded).toEqual(JSON.parse(JSON.stringify(sample)));
      }
    }),
  );

  it("rejects a trace with a non-numeric metric", () => {
    const bad = { ...makeTrace(), totalTokensIn: "lots" };
    expect(Result.isFailure(Schema.decodeUnknownResult(TraceRecordSchema)(bad))).toBe(true);
  });
});

describe("ExtensionConfigSchema", () => {
  it("fills every default for an empty mount config", () => {
    expect(Schema.decodeUnknownSync(ExtensionConfigSchema)({})).toEqual({
      storage: "auto",
      blobPrefix: "eve-time-travel/",
      dataDir: ".data/time-travel",
      maxTraces: 100,
      redactKeys: ["apiKey", "token", "secret", "password", "authorization"],
    });
  });

  it("validates synchronously through the Standard Schema eve calls", () => {
    const result = Schema.toStandardSchemaV1(ExtensionConfigSchema)["~standard"].validate({ maxTraces: 0 });
    expect(result).not.toBeInstanceOf(Promise);
    expect((result as { issues?: unknown[] }).issues).toHaveLength(1);
  });
});

describe("toEveSchema", () => {
  it("exposes a JSON Schema object with optional defaulted keys and validates with defaults", () => {
    const schema = toEveSchema(
      Schema.Struct({
        sessionId: Schema.String.annotate({ description: "Trace id." }),
        limit: Schema.Int.annotate({ default: 15 }).pipe(Schema.withDecodingDefaultKey(Effect.succeed(15))),
      }),
    );
    const jsonSchema = schema["~standard"].jsonSchema.input({ target: "draft-2020-12" });
    expect(jsonSchema).toMatchObject({
      type: "object",
      required: ["sessionId"],
      properties: { sessionId: { type: "string", description: "Trace id." }, limit: { type: "integer", default: 15 } },
    });
    expect(schema["~standard"].validate({ sessionId: "s" })).toEqual({ value: { sessionId: "s", limit: 15 } });
  });
});

describe("traced Effect entry points", () => {
  it.effect("diffTracesEffect, buildCounterfactualForkEffect, and generateEvalEffect succeed on the samples", () =>
    Effect.gen(function* () {
      const [parent, fork] = SAMPLE_TRACES;
      const diff = yield* diffTracesEffect(parent!, fork!);
      expect(diff.outcomeChanged).toBe(true);

      const forked = yield* buildCounterfactualForkEffect(parent!, { branchStepIndex: 3, injectedSteering: "Summarize." });
      expect(forked.fork?.parentSessionId).toBe(parent!.sessionId);

      const generated = yield* generateEvalEffect(forked);
      expect(generated.filename.endsWith(".eval.ts")).toBe(true);
    }),
  );

  it.effect("buildCounterfactualForkEffect turns a simulator crash into a ForkError", () =>
    Effect.gen(function* () {
      const broken = { ...SAMPLE_TRACES[0]!, toolCalls: null } as never;
      const error = yield* Effect.flip(buildCounterfactualForkEffect(broken, { branchStepIndex: 0 }));
      expect(error._tag).toBe("ForkError");
      expect(error.message).toContain(`Fork of "${SAMPLE_TRACES[0]!.sessionId}" failed`);
    }),
  );

  it.effect("generateEvalEffect turns a codegen crash into an EvalCodegenError", () =>
    Effect.gen(function* () {
      const broken = { ...makeTrace(), toolCalls: null } as never;
      const recovered = yield* generateEvalEffect(broken).pipe(
        Effect.as("generated"),
        Effect.catchTag("EvalCodegenError", (e) => Effect.succeed(`failed for ${e.sessionId}`)),
      );
      expect(recovered).toMatch(/^failed for session-/);
    }),
  );
});
