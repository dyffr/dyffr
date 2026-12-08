import type { JsonValue } from "../common.types";
import { UnimplementedError } from "../errors.types";
import type { JsonSchemaObject, SchemaSource, StandardSchemaResult } from "./standard.types";

export function extractJsonSchemaCore<TOutput>(_schema: SchemaSource<TOutput>): JsonSchemaObject {
  throw new UnimplementedError("extractJsonSchema");
}

export function validateWithSchemaCore<TOutput>(_schema: SchemaSource<TOutput>, _input: JsonValue): Promise<StandardSchemaResult<TOutput>> {
  throw new UnimplementedError("validateWithSchema");
}
