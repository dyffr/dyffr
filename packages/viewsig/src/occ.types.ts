import type { FieldsLookup, JsonValue, ScopeMetadata } from "@dyffr/contracts";

export interface VisibilityCheckInput {
  readonly targetKey: string;
  readonly requiredFields?: readonly string[] | undefined;
  readonly fieldsRegistry?: FieldsLookup | undefined;
  readonly inWindow?: boolean | ((afterKey: string | undefined, cutKey: string | undefined) => boolean) | undefined;
  readonly compareKeys?: ((a: string, b: string) => number) | undefined;
}

export interface ScopeValidationInput {
  readonly tokenScope: string | null;
  readonly defaultReadScope: string;
  readonly expectedWriteScopeFilters: JsonValue;
  readonly expectedAuthzIdentity?: string | undefined;
  readonly expectedSchemaHash?: string | undefined;
  readonly resolveScopeMeta?: ((scope: string) => ScopeMetadata | null | Promise<ScopeMetadata | null>) | undefined;
}

export type MatchPrefixFn = (fullOrPrefix: string, candidate: string) => boolean;

export type DecodeFieldsFn = (knownPaths: readonly string[], fieldsTag: string, fieldsRegistry?: FieldsLookup) => readonly string[] | null;
