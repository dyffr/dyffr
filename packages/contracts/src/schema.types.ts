import type { EntityRecord, JsonObject, JsonValue, PriorityRankRule } from "./common.types";

export type FieldClass = "key" | "identity" | "semantic" | "volatile" | "secret" | "noise";

export interface EntityPolicyConfig<TEntity extends EntityRecord = EntityRecord> {
  readonly key: Extract<keyof TEntity, string> | string;
  readonly identity?: readonly string[] | undefined;
  readonly volatile?: readonly string[] | undefined;
  readonly writableVolatile?: readonly string[] | undefined;
  readonly secret?: readonly string[] | undefined;
  readonly noise?: readonly string[] | undefined;
  readonly keyedMaps?: Readonly<Record<string, string>> | undefined;
  readonly priorityRanks?: readonly PriorityRankRule[] | undefined;
  readonly knownPaths?: readonly string[] | undefined;
}

export interface CompiledEntityPolicy<TEntity extends EntityRecord = EntityRecord> {
  readonly name: string;
  readonly keyField: string;
  readonly config: EntityPolicyConfig<TEntity>;
  readonly knownPaths: readonly string[];
  readonly fieldClasses: Readonly<Record<string, FieldClass>>;
  readonly writableVolatile: readonly string[];
  readonly keyedMaps: Readonly<Record<string, string>>;
  readonly isClosedSchema: boolean;
  readonly priorityRanks: readonly PriorityRankRule[];
}

export interface EntityPolicyIr {
  readonly version: 1;
  readonly name: string;
  readonly key: string;
  readonly identity: readonly string[];
  readonly volatile: readonly string[];
  readonly writableVolatile: readonly string[];
  readonly secret: readonly string[];
  readonly noise: readonly string[];
  readonly keyedMaps: Readonly<Record<string, string>>;
  readonly knownPaths: readonly string[];
  readonly isClosedSchema: boolean;
  readonly priorityRanks: readonly PriorityRankRule[];
}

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

export interface StandardJsonSchemaHooks {
  readonly input: (options: { readonly target: string }) => object;
  readonly output?: ((options: { readonly target: string }) => object) | undefined;
}

export interface StandardSchemaLike<TOutput> {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (value: JsonValue) => StandardSchemaResult<TOutput> | Promise<StandardSchemaResult<TOutput>>;
    readonly jsonSchema?: StandardJsonSchemaHooks | undefined;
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
  readonly decode: (value: JsonObject) => StandardSchemaResult<TOutput>;
};

export type SchemaSource<TOutput = JsonObject> = StandardSchemaLike<TOutput> | JsonSchemaSpec<TOutput>;
