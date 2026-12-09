import { type JsonSchemaObject, type JsonValue, type SchemaSource, type StandardSchemaResult, UnimplementedError } from "@dyffr/contracts";

export function extractJsonSchemaCore<TOutput>(_schema: SchemaSource<TOutput>): JsonSchemaObject {
  throw new UnimplementedError("extractJsonSchema");
}

export function validateWithSchemaCore<TOutput>(_schema: SchemaSource<TOutput>, _input: JsonValue): Promise<StandardSchemaResult<TOutput>> {
  throw new UnimplementedError("validateWithSchema");
}
