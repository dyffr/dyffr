import type { AuthzIdentity, Blake3Hasher, CompiledEntityPolicy, EntityRecord, JsonValue, ProtocolVersion } from "@dyffr/contracts";
import { encodeCanonicalCbor } from "./cbor.wire";
import {
  blake3HashCore,
  computeCasDigestCore,
  computeSchemaHashCore,
  computeScopeCore,
  computeStateDigestCore,
  defaultBlake3HasherCore,
  toBase64UrlPrefixCore,
} from "./hash.core";

export function defaultBlake3Hasher(data: Uint8Array): Uint8Array {
  return defaultBlake3HasherCore(data);
}

export function blake3Hash(data: Uint8Array, hasher?: Blake3Hasher): Uint8Array {
  return blake3HashCore(data, hasher);
}

export function toBase64UrlPrefix(digest: Uint8Array, chars?: number): string {
  return toBase64UrlPrefixCore(digest, chars);
}

export function computeSchemaHash<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, hasher?: Blake3Hasher): string {
  return computeSchemaHashCore(policy, encodeCanonicalCbor, hasher);
}

export function computeScope(
  protocolVer: ProtocolVersion,
  cmd: string,
  filters: JsonValue,
  authz: AuthzIdentity,
  schemaHash: string,
  hasher?: Blake3Hasher,
): string {
  return computeScopeCore(protocolVer, cmd, filters, authz, schemaHash, encodeCanonicalCbor, hasher);
}

export function computeStateDigest(protocolVer: ProtocolVersion, canonicalEntities: readonly JsonValue[], hasher?: Blake3Hasher): string {
  return computeStateDigestCore(protocolVer, canonicalEntities, encodeCanonicalCbor, hasher);
}

export function computeCasDigest(pairs: readonly (readonly [string, string])[], hasher?: Blake3Hasher): string {
  return computeCasDigestCore(pairs, encodeCanonicalCbor, hasher);
}
