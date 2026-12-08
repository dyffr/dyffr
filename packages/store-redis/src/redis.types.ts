import type { CryptoProvider, ProtocolVersion } from "@dyffr/codec";

export interface RedisStoreOptions {
  readonly url?: string | undefined;
  readonly keyPrefix?: string | undefined;
  readonly ttlSeconds?: number | undefined;
  readonly protocolVer?: ProtocolVersion | undefined;
  readonly crypto?: CryptoProvider | undefined;
}
