import type { ProtocolVersion, StoreBundle } from "@dyffr/contracts";
import { decodeBinRecord, decodeIntentRecord, encodeBinRecord, encodeIntentRecord, parseScopeMetaText } from "@dyffr/store";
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
  return createRedisStoreCore(options, {
    encodeBin: encodeBinRecord,
    decodeBin: decodeBinRecord,
    encodeIntent: encodeIntentRecord,
    decodeIntent: decodeIntentRecord,
    parseScopeMeta: parseScopeMetaText,
  });
}
