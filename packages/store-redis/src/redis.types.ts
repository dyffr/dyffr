import type { CryptoProvider, ProtocolVersion } from "@dyffr/contracts";

export interface RedisClientAdapter {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<string | null>;
  setNx?(key: string, value: string, ttlSeconds?: number): Promise<boolean>;
  del(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  sadd(key: string, member: string): Promise<number>;
  smembers(key: string): Promise<readonly string[]>;
}

export interface RedisStoreOptions {
  readonly url?: string | undefined;
  readonly keyPrefix?: string | undefined;
  readonly ttlSeconds?: number | undefined;
  readonly protocolVer?: ProtocolVersion | undefined;
  readonly crypto?: CryptoProvider | undefined;
  readonly client?: RedisClientAdapter | undefined;
}
