import type { JsonObject, JsonSchemaObject, JsonValue, SchemaSource, StandardSchemaLike, StandardSchemaResult } from "@dyffr/contracts";
import { createJsonSchemaCore, extractJsonSchemaCore, validateWithSchemaCore } from "./standard.core";

export function extractJsonSchema<TOutput>(schema: SchemaSource<TOutput>): JsonSchemaObject {
  return extractJsonSchemaCore(schema);
}

export function validateWithSchema<TOutput>(schema: SchemaSource<TOutput>, input: JsonValue): Promise<StandardSchemaResult<TOutput>> {
  return validateWithSchemaCore(schema, input);
}

export function createJsonSchema(schema: JsonSchemaObject): StandardSchemaLike<JsonObject> {
  return createJsonSchemaCore(schema);
}
