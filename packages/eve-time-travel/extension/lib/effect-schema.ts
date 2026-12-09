import { Schema } from "effect";

/**
 * Bridges an Effect `Schema` to the schema contract eve accepts for `defineTool`,
 * `defineWorkflowTool`, `defineExtension`, and `defineDynamicSchedules`.
 *
 * `toStandardSchemaV1` makes eve validate (and decode, so `withDecodingDefaultKey`
 * defaults apply) with Effect itself and infer the `execute` input type from the
 * schema's decoded `Type`. `toStandardJSONSchemaV1` adds the JSON Schema eve sends
 * to the model, generated from the schema's encoded side.
 *
 * Gotcha: `Schema.Struct({})` emits `{ "not": { "type": "null" } }`, which model
 * providers reject as tool parameters. Use `Schema.Record(Schema.String, Schema.Unknown)`
 * for a tool that takes no input; it emits `{ "type": "object" }`.
 */
export function toEveSchema<S extends Schema.Codec<any, any, never, never>>(schema: S) {
  return Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(schema));
}
