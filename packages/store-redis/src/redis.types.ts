import type { CryptoProvider } from "@dyffr/contracts";

export interface RedisClientAdapter {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<string | null>;
  setNx?(key: string, value: string, ttlSeconds?: number): Promise<boolean>;
  del(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<number>;
  sadd(key: string, member: string): Promise<number>;
  srem(key: string, member: string): Promise<number>;
  smembers(key: string): Promise<readonly string[]>;
  eval?(script: string, keys: readonly string[], args: readonly string[]): Promise<string | null>;
}

export interface RedisStoreOptions {
  readonly url?: string | undefined;
  readonly keyPrefix?: string | undefined;
  readonly ttlSeconds?: number | undefined;
  readonly crypto: CryptoProvider;
  readonly client?: RedisClientAdapter | undefined;
}
