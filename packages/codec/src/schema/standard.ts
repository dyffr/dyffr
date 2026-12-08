import { UnimplementedError } from "../errors";
import type { JsonObject, JsonValue } from "./crypto";

export interface StandardSchemaPathSegment {
  readonly key: PropertyKey;
}

export interface StandardSchemaIssue {
  readonly message: string;
  readonly path?: readonly (PropertyKey | StandardSchemaPathSegment)[] | undefined;
}

export type StandardSchemaResult<TOutput> =
  | { readonly value: TOutput; readonly issues?: undefined }
  | { readonly issues: readonly StandardSchemaIssue[] };

export interface StandardSchemaLike<TOutput> {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (value: JsonValue) => StandardSchemaResult<TOutput> | Promise<StandardSchemaResult<TOutput>>;
  };
  readonly jsonSchema?: JsonSchemaObject | undefined;
}

export interface JsonSchemaProperty {
  readonly type?: string | undefined;
  readonly enum?: readonly JsonValue[] | undefined;
  readonly description?: string | undefined;
  readonly items?: JsonSchemaProperty | undefined;
  readonly properties?: Readonly<Record<string, JsonSchemaProperty>> | undefined;
  readonly required?: readonly string[] | undefined;
  readonly additionalProperties?: boolean | JsonSchemaProperty | undefined;
}

export interface JsonSchemaObject {
  readonly $schema?: string | undefined;
  readonly type: "object";
  readonly properties: Readonly<Record<string, JsonSchemaProperty>>;
  readonly required?: readonly string[] | undefined;
  readonly additionalProperties?: boolean | undefined;
}

export type JsonSchemaSpec<TOutput = JsonObject> = JsonSchemaObject & {
  readonly _output?: TOutput | undefined;
};

export type SchemaSource<TOutput = JsonObject> = StandardSchemaLike<TOutput> | JsonSchemaSpec<TOutput>;

export function extractJsonSchema<TOutput>(_schema: SchemaSource<TOutput>): JsonSchemaObject {
  throw new UnimplementedError("extractJsonSchema");
}

export function validateWithSchema<TOutput>(_schema: SchemaSource<TOutput>, _input: JsonValue): Promise<StandardSchemaResult<TOutput>> {
  throw new UnimplementedError("validateWithSchema");
}
