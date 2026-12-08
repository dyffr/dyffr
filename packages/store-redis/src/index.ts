import { type CryptoProvider, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
import type { StoreBundle } from "@dyffr/store";

export interface RedisStoreOptions {
  readonly url?: string | undefined;
  readonly keyPrefix?: string | undefined;
  readonly ttlSeconds?: number | undefined;
  readonly protocolVer?: ProtocolVersion | undefined;
  readonly crypto?: CryptoProvider | undefined;
}

export function buildRedisKey(
  _prefix: string,
  _ver: ProtocolVersion,
  _kind: "scope" | "state" | "intent",
  _scope: string,
  _subKey?: string,
): string {
  throw new UnimplementedError("buildRedisKey");
}

export function createRedisStore(_options?: RedisStoreOptions): StoreBundle {
  throw new UnimplementedError("createRedisStore");
}
