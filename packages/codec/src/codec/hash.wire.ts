import type { AuthzIdentity, EntityRecord, JsonValue, ProtocolVersion } from "../common.types";
import type { Blake3Hasher } from "../schema/crypto.types";
import type { CompiledEntityPolicy } from "../schema/policy.types";
import {
  blake3HashCore,
  computeCasDigestCore,
  computeSchemaHashCore,
  computeScopeCore,
  computeStateDigestCore,
  defaultBlake3HasherCore,
  matchesDigestPrefixCore,
  percentDecodeTokenPartCore,
  percentEncodeTokenPartCore,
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

export function matchesDigestPrefix(fullOrPrefix: string, candidate: string): boolean {
  return matchesDigestPrefixCore(fullOrPrefix, candidate);
}

export function percentEncodeTokenPart(value: string): string {
  return percentEncodeTokenPartCore(value);
}

export function percentDecodeTokenPart(value: string): string {
  return percentDecodeTokenPartCore(value);
}

export function computeSchemaHash<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, hasher?: Blake3Hasher): string {
  return computeSchemaHashCore(policy, hasher);
}

export function computeScope(
  protocolVer: ProtocolVersion,
  cmd: string,
  filters: JsonValue,
  authz: AuthzIdentity,
  schemaHash: string,
  hasher?: Blake3Hasher,
): string {
  return computeScopeCore(protocolVer, cmd, filters, authz, schemaHash, hasher);
}

export function computeStateDigest(protocolVer: ProtocolVersion, canonicalEntities: readonly JsonValue[], hasher?: Blake3Hasher): string {
  return computeStateDigestCore(protocolVer, canonicalEntities, hasher);
}

export function computeCasDigest(pairs: readonly (readonly [string, string])[], hasher?: Blake3Hasher): string {
  return computeCasDigestCore(pairs, hasher);
}
