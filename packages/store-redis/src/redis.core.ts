import { type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
import type { StoreBundle } from "@dyffr/store";
import type { RedisStoreOptions } from "./redis.types";

export function buildRedisKeyCore(
  _prefix: string,
  _ver: ProtocolVersion,
  _kind: "scope" | "state" | "intent",
  _scope: string,
  _subKey?: string,
): string {
  throw new UnimplementedError("buildRedisKey");
}

export function createRedisStoreCore(_options?: RedisStoreOptions): StoreBundle {
  throw new UnimplementedError("createRedisStore");
}
