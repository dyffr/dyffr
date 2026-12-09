import type { JsonSchemaObject, JsonValue, SchemaSource, StandardSchemaResult } from "@dyffr/contracts";
import { extractJsonSchemaCore, validateWithSchemaCore } from "./standard.core";

export function extractJsonSchema<TOutput>(schema: SchemaSource<TOutput>): JsonSchemaObject {
  return extractJsonSchemaCore(schema);
}

export function validateWithSchema<TOutput>(schema: SchemaSource<TOutput>, input: JsonValue): Promise<StandardSchemaResult<TOutput>> {
  return validateWithSchemaCore(schema, input);
}
