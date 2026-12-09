import {
  type AuthzIdentity,
  type Blake3Hasher,
  type CompiledEntityPolicy,
  type EntityRecord,
  type JsonValue,
  type ProtocolVersion,
  UnimplementedError,
} from "@dyffr/contracts";

export function defaultBlake3HasherCore(_data: Uint8Array): Uint8Array {
  throw new UnimplementedError("defaultBlake3Hasher");
}

export function blake3HashCore(_data: Uint8Array, _hasher?: Blake3Hasher): Uint8Array {
  throw new UnimplementedError("blake3Hash");
}

export function toBase64UrlPrefixCore(_digest: Uint8Array, _chars?: number): string {
  throw new UnimplementedError("toBase64UrlPrefix");
}

export function computeSchemaHashCore<TEntity extends EntityRecord>(
  _policy: CompiledEntityPolicy<TEntity>,
  _hasher?: Blake3Hasher,
): string {
  throw new UnimplementedError("computeSchemaHash");
}

export function computeScopeCore(
  _protocolVer: ProtocolVersion,
  _cmd: string,
  _filters: JsonValue,
  _authz: AuthzIdentity,
  _schemaHash: string,
  _hasher?: Blake3Hasher,
): string {
  throw new UnimplementedError("computeScope");
}

export function computeStateDigestCore(
  _protocolVer: ProtocolVersion,
  _canonicalEntities: readonly JsonValue[],
  _hasher?: Blake3Hasher,
): string {
  throw new UnimplementedError("computeStateDigest");
}

export function computeCasDigestCore(_pairs: readonly (readonly [string, string])[], _hasher?: Blake3Hasher): string {
  throw new UnimplementedError("computeCasDigest");
}
