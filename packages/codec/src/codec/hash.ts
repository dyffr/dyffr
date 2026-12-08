import { UnimplementedError } from "../errors";
import type { AuthzIdentity, Blake3Hasher, EntityRecord, JsonValue, ProtocolVersion } from "../schema/crypto";
import type { CompiledEntityPolicy } from "../schema/policy";

export const WIRE_PREFIX_CHARS: number = 8;

export function defaultBlake3Hasher(_data: Uint8Array): Uint8Array {
  throw new UnimplementedError("defaultBlake3Hasher");
}

export function blake3Hash(_data: Uint8Array, _hasher?: Blake3Hasher): Uint8Array {
  throw new UnimplementedError("blake3Hash");
}

export function toBase64UrlPrefix(_digest: Uint8Array, _chars?: number): string {
  throw new UnimplementedError("toBase64UrlPrefix");
}

export function matchesDigestPrefix(_fullOrPrefix: string, _candidate: string): boolean {
  throw new UnimplementedError("matchesDigestPrefix");
}

export function percentEncodeTokenPart(_value: string): string {
  throw new UnimplementedError("percentEncodeTokenPart");
}

export function percentDecodeTokenPart(_value: string): string {
  throw new UnimplementedError("percentDecodeTokenPart");
}

export function computeSchemaHash<TEntity extends EntityRecord>(_policy: CompiledEntityPolicy<TEntity>, _hasher?: Blake3Hasher): string {
  throw new UnimplementedError("computeSchemaHash");
}

export function computeScope(
  _protocolVer: ProtocolVersion,
  _cmd: string,
  _filters: JsonValue,
  _authz: AuthzIdentity,
  _schemaHash: string,
  _hasher?: Blake3Hasher,
): string {
  throw new UnimplementedError("computeScope");
}

export function computeStateDigest(
  _protocolVer: ProtocolVersion,
  _canonicalEntities: readonly JsonValue[],
  _hasher?: Blake3Hasher,
): string {
  throw new UnimplementedError("computeStateDigest");
}

export function computeCasDigest(_pairs: readonly (readonly [string, string])[], _hasher?: Blake3Hasher): string {
  throw new UnimplementedError("computeCasDigest");
}
