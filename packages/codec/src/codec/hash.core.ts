import type { AuthzIdentity, EntityRecord, JsonValue, ProtocolVersion } from "../common.types";
import { UnimplementedError } from "../errors.types";
import type { Blake3Hasher } from "../schema/crypto.types";
import type { CompiledEntityPolicy } from "../schema/policy.types";

export function defaultBlake3HasherCore(_data: Uint8Array): Uint8Array {
  throw new UnimplementedError("defaultBlake3Hasher");
}

export function blake3HashCore(_data: Uint8Array, _hasher?: Blake3Hasher): Uint8Array {
  throw new UnimplementedError("blake3Hash");
}

export function toBase64UrlPrefixCore(_digest: Uint8Array, _chars?: number): string {
  throw new UnimplementedError("toBase64UrlPrefix");
}

export function matchesDigestPrefixCore(_fullOrPrefix: string, _candidate: string): boolean {
  throw new UnimplementedError("matchesDigestPrefix");
}

export function percentEncodeTokenPartCore(_value: string): string {
  throw new UnimplementedError("percentEncodeTokenPart");
}

export function percentDecodeTokenPartCore(_value: string): string {
  throw new UnimplementedError("percentDecodeTokenPart");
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
