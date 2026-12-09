import {
  type AuthzIdentity,
  type Blake3Hasher,
  type CompiledEntityPolicy,
  type EntityRecord,
  type JsonObject,
  type JsonValue,
  type ProtocolVersion,
  blake3Digest,
  compareUtf8,
  encodeBase64Url,
  isJsonArray,
} from "@dyffr/contracts";

type EncodeCborFn = (value: JsonValue) => Uint8Array;

function hashCbor(value: JsonValue, encodeCbor: EncodeCborFn, hasher?: Blake3Hasher): Uint8Array {
  return blake3HashCore(encodeCbor(value), hasher);
}

export function defaultBlake3HasherCore(data: Uint8Array): Uint8Array {
  return blake3Digest(data, 16);
}

export function blake3HashCore(data: Uint8Array, hasher?: Blake3Hasher): Uint8Array {
  return hasher ? hasher(data) : defaultBlake3HasherCore(data);
}

export function toBase64UrlPrefixCore(digest: Uint8Array, chars?: number): string {
  const full = encodeBase64Url(digest);
  return chars === undefined ? full : full.slice(0, chars);
}

export function computeSchemaHashCore<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  encodeCbor: EncodeCborFn,
  hasher?: Blake3Hasher,
): string {
  const classPairs = Object.entries(policy.fieldClasses)
    .toSorted(([a], [b]) => compareUtf8(a, b))
    .map(([path, cls]): readonly [string, string] => [path, cls]);
  const mapPairs = Object.entries(policy.keyedMaps)
    .toSorted(([a], [b]) => compareUtf8(a, b))
    .map(([path, subKey]): readonly [string, string] => [path, subKey]);
  const rankObjs: JsonObject[] = policy.priorityRanks
    .toSorted((a, b) => compareUtf8(a.path, b.path))
    .map((rule) =>
      rule.defaultRank !== undefined
        ? { path: rule.path, map: rule.map, defaultRank: rule.defaultRank }
        : { path: rule.path, map: rule.map },
    );
  const tuple: JsonValue = [1, policy.name, policy.keyField, classPairs, mapPairs, rankObjs];
  return toBase64UrlPrefixCore(hashCbor(tuple, encodeCbor, hasher), 22);
}

export function computeScopeCore(
  protocolVer: ProtocolVersion,
  cmd: string,
  filters: JsonValue,
  authz: AuthzIdentity,
  schemaHash: string,
  encodeCbor: EncodeCborFn,
  hasher?: Blake3Hasher,
): string {
  const scopeVal: JsonValue = isJsonArray(authz.scope) ? authz.scope : authz.scope;
  const tuple: JsonValue = [protocolVer, cmd, filters, { principal: authz.principal, scope: scopeVal }, schemaHash];
  return toBase64UrlPrefixCore(hashCbor(tuple, encodeCbor, hasher), 22);
}

export function computeStateDigestCore(
  protocolVer: ProtocolVersion,
  canonicalEntities: readonly JsonValue[],
  encodeCbor: EncodeCborFn,
  hasher?: Blake3Hasher,
): string {
  return toBase64UrlPrefixCore(hashCbor([protocolVer, canonicalEntities], encodeCbor, hasher), 22);
}

export function computeCasDigestCore(
  pairs: readonly (readonly [string, string])[],
  encodeCbor: EncodeCborFn,
  hasher?: Blake3Hasher,
): string {
  const sorted = pairs.toSorted(([a], [b]) => compareUtf8(a, b)).map(([k, v]): readonly [string, string] => [k, v]);
  return encodeBase64Url(hashCbor(sorted, encodeCbor, hasher).subarray(0, 8));
}
