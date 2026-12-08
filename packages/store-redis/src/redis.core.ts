import { type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
import type { StoreBundle } from "@dyffr/store";
import type { RedisStoreOptions } from "./redis.types";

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
