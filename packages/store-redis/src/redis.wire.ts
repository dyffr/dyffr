import type { ProtocolVersion, StoreBundle } from "@dyffr/contracts";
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
