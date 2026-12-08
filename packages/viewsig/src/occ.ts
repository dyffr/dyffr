import { type CompiledEntityPolicy, type EntityRecord, type JsonValue, UnimplementedError } from "@dyffr/codec";
import type { FieldsRegistry, ViewSig } from "./token";

export interface ScopeMetadata {
  readonly scope: string;
  readonly command: string;
  readonly canonical_filters: JsonValue;
  readonly authz_identity: string;
  readonly schema_hash: string;
  readonly known_fields?: Readonly<Record<string, readonly string[]>> | undefined;
}

export interface VisibilityCheckInput {
  readonly targetKey: string;
  readonly requiredFields?: readonly string[] | undefined;
  readonly fieldsRegistry?: FieldsRegistry | undefined;
  readonly knownFields?: Readonly<Record<string, readonly string[]>> | undefined;
  readonly targetInWindow?: boolean | undefined;
  readonly inWindow?: ((afterKey: string | undefined, cutKey: string | undefined) => boolean) | undefined;
}

export interface ScopeValidationInput {
  readonly tokenScope: string | null;
  readonly defaultReadScope: string;
  readonly expectedWriteScopeFilters: JsonValue;
  readonly expectedAuthzIdentity?: string | undefined;
  readonly expectedSchemaHash?: string | undefined;
  readonly resolveScopeMeta?: ((scope: string) => ScopeMetadata | null | Promise<ScopeMetadata | null>) | undefined;
}

export function assertScopeCompatible(_input: ScopeValidationInput): Promise<void> {
  throw new UnimplementedError("assertScopeCompatible");
}

export function assertVisible<TEntity extends EntityRecord>(
  _policy: CompiledEntityPolicy<TEntity>,
  _viewSig: ViewSig | null,
  _input: VisibilityCheckInput,
): void {
  throw new UnimplementedError("assertVisible");
}
