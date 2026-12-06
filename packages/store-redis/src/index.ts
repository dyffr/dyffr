import { type CryptoProvider, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
import type { StoreBundle } from "@dyffr/store";
import type { ScopeMetadata } from "@dyffr/viewsig";

export interface RedisStoreOptions {
  readonly url?: string | undefined;
  readonly keyPrefix?: string | undefined;
  readonly ttlSeconds?: number | undefined;
  readonly protocolVer?: ProtocolVersion | undefined;
  readonly crypto?: CryptoProvider | undefined;
  readonly defaultScopeMeta?: ScopeMetadata | undefined;
}

export function createRedisStore(_options?: RedisStoreOptions): StoreBundle {
  throw new UnimplementedError("createRedisStore");
}
