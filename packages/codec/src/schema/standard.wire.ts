import type { JsonValue } from "../common.types";
import { extractJsonSchemaCore, validateWithSchemaCore } from "./standard.core";
import type { JsonSchemaObject, SchemaSource, StandardSchemaResult } from "./standard.types";

export function extractJsonSchema<TOutput>(schema: SchemaSource<TOutput>): JsonSchemaObject {
  return extractJsonSchemaCore(schema);
}

export function validateWithSchema<TOutput>(schema: SchemaSource<TOutput>, input: JsonValue): Promise<StandardSchemaResult<TOutput>> {
  return validateWithSchemaCore(schema, input);
}
