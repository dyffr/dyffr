import type { Blake3Hasher, EntityRecord, JsonObject, JsonValue, ProtocolVersion } from "./common.types";

export const WIRE_PREFIX_CHARS: number = 8;

export type DiffOp =
  | { readonly kind: "add"; readonly key: string; readonly attrs: JsonObject }
  | { readonly kind: "remove"; readonly key: string }
  | { readonly kind: "collapse"; readonly prefix: string; readonly count: number }
  | { readonly kind: "replace"; readonly key: string; readonly pointer: string; readonly prev: JsonValue; readonly next: JsonValue }
  | { readonly kind: "insert"; readonly key: string; readonly pointer: string; readonly value: JsonValue }
  | { readonly kind: "delete"; readonly key: string; readonly pointer: string }
  | { readonly kind: "reveal"; readonly key: string; readonly attrs: JsonObject }
  | { readonly kind: "hide"; readonly count: number };

export type FrameKind = "snapshot" | "delta" | "unchanged" | "plan";

export type TransportFrameKind = FrameKind | "ambiguous";

export type PrecondStatus = "ok" | "stale" | "unverified";

export interface FrameBoundary {
  readonly shown: number;
  readonly total: number;
  readonly has_more?: boolean | undefined;
  readonly after: string;
}

export interface FrameJsonEnvelope {
  readonly token: string | null;
  readonly kind: FrameKind;
  readonly entities?: readonly JsonObject[] | undefined;
  readonly ops?: readonly DiffOp[] | undefined;
  readonly precond?: PrecondStatus | undefined;
  readonly boundary?: FrameBoundary | undefined;
}

export interface FramePayload {
  readonly kind: TransportFrameKind;
  readonly token: string | null;
  readonly text: string;
  readonly json: string;
}

export interface ViewSig {
  readonly fieldsTag?: string | undefined;
  readonly afterKey?: string | undefined;
  readonly cutKey?: string | undefined;
  readonly hop: number;
}

export interface ParsedToken {
  readonly scope: string | null;
  readonly state: string;
  readonly cas: string;
  readonly viewSig: ViewSig | null;
}

export interface FieldsRegistry {
  resolve(fieldsDigest4: string): readonly string[] | null;
  register(fields: readonly string[], hasher?: Blake3Hasher): string;
}

export type FieldsLookup = FieldsRegistry | ((fieldsDigest4: string) => readonly string[] | null);

export interface ScopeMetadata {
  readonly scope: string;
  readonly command: string;
  readonly canonical_filters: JsonValue;
  readonly authz_identity: string;
  readonly schema_hash: string;
  readonly known_fields?: Readonly<Record<string, readonly string[]>> | undefined;
  readonly issued_views?: Readonly<Record<string, readonly string[]>> | undefined;
}

export interface BaselineCache<TEntity extends EntityRecord = EntityRecord> {
  get(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): readonly TEntity[] | null;
  put(ver: ProtocolVersion, scope: string, state: string, entities: readonly TEntity[]): void;
}
