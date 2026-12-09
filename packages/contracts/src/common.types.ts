export type ProtocolVersion = 1;

export const PROTOCOL_VERSION: ProtocolVersion = 1;

export type JsonPrimitive = string | number | boolean | null;

export type JsonValue = JsonPrimitive | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export type JsonObject = { readonly [key: string]: JsonValue };

export type EntityValue = JsonValue | undefined;

export type EntityRecord = { readonly [key: string]: EntityValue };

export interface AuthzIdentity {
  readonly principal: string;
  readonly scope: string | readonly string[];
}

export interface PriorityRankRule {
  readonly path: string;
  readonly map: Readonly<Record<string, number>>;
  readonly defaultRank?: number | undefined;
}

export type EntityPriority<TEntity extends EntityRecord = EntityRecord> = ((entity: TEntity) => number) | Readonly<Record<string, number>>;

export interface EntitySnapshot<TEntity extends EntityRecord = EntityRecord> {
  readonly entities: readonly TEntity[];
  readonly cas: string;
  readonly upstreamTruncated?: boolean | undefined;
}

export interface CryptoProvider {
  readonly hmac: (value: string, fieldPath?: string) => string;
  readonly versionId?: ((value: string) => string) | undefined;
}

export type Blake3Hasher = (data: Uint8Array) => Uint8Array;
