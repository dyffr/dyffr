import type { ProtocolVersion } from "@dyffr/codec";
import type { StoreBundle } from "@dyffr/store";
import { buildRedisKeyCore, createRedisStoreCore } from "./redis.core";
import type { RedisStoreOptions } from "./redis.types";

export function buildRedisKey(
  prefix: string,
  ver: ProtocolVersion,
  kind: "scope" | "state" | "intent",
  scope: string,
  subKey?: string,
): string {
  return buildRedisKeyCore(prefix, ver, kind, scope, subKey);
}

export function createRedisStore(options?: RedisStoreOptions): StoreBundle {
  return createRedisStoreCore(options);
}
