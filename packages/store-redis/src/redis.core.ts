import {
  type BaselineEntry,
  type BaselineStore,
  type IntentRecord,
  type IntentStore,
  PROTOCOL_VERSION,
  type ProtocolVersion,
  type StoreBundle,
  WIRE_PREFIX_CHARS,
  blake3Digest,
  decodeBase64Url,
  encodeBase64Url,
  encodeUtf8,
  findUniquePrefixHit,
} from "@dyffr/contracts";
import { RedisClient } from "bun";
import type { RedisClientAdapter, RedisStoreOptions } from "./redis.types";

interface RedisBaselineDeps {
  readonly encodeBin: (entry: BaselineEntry) => Uint8Array;
  readonly decodeBin: (bytes: Uint8Array, scope: string, expectedStateOrPrefix?: string) => BaselineEntry;
  readonly parseScopeMeta: (text: string) => ReturnType<BaselineStore["getScopeMeta"]> extends Promise<infer R> ? R : never;
}

interface RedisIntentDeps {
  readonly encodeIntent: (record: IntentRecord) => Uint8Array;
  readonly decodeIntent: (bytes: Uint8Array) => IntentRecord;
}

type RedisStoreDeps = RedisBaselineDeps & RedisIntentDeps;

function defaultClientAdapter(url?: string): RedisClientAdapter {
  const client = url !== undefined ? new RedisClient(url) : Bun.redis;
  return {
    get: (key) => client.get(key),
    set: (key, value) => client.set(key, value),
    del: (key) => client.del(key),
    incr: (key) => client.incr(key),
    expire: (key, seconds) => client.expire(key, seconds),
    sadd: (key, member) => client.sadd(key, member),
    smembers: (key) => client.smembers(key),
  };
}

export function buildRedisKeyCore(
  prefix: string,
  ver: ProtocolVersion,
  kind: "scope" | "state" | "intent",
  scope: string,
  subKey?: string,
): string {
  const base = `${prefix}:v${String(ver)}:${kind}:${scope}`;
  return subKey !== undefined ? `${base}:${subKey}` : base;
}

async function resolveIndexHit(client: RedisClientAdapter, indexKey: string, candidateOrPrefix: string): Promise<string | null> {
  if (candidateOrPrefix.length > WIRE_PREFIX_CHARS) return candidateOrPrefix;
  const members = await client.smembers(indexKey);
  const hit = findUniquePrefixHit(members, candidateOrPrefix);
  return hit === "miss" || hit === "ambiguous" ? null : hit;
}

function createRedisBaselines(
  client: RedisClientAdapter,
  prefix: string,
  ttlSeconds: number | undefined,
  deps: RedisStoreDeps,
): BaselineStore {
  const scopeSetKey = (ver: ProtocolVersion): string => `${prefix}:v${String(ver)}:scopes`;
  const stateSetKey = (ver: ProtocolVersion, scope: string): string => `${prefix}:v${String(ver)}:states:${scope}`;
  return {
    getBaseline: async (ver, scopeOrPrefix, stateOrPrefix) => {
      const scope = await resolveIndexHit(client, scopeSetKey(ver), scopeOrPrefix);
      if (scope === null) return null;
      const state = await resolveIndexHit(client, stateSetKey(ver, scope), stateOrPrefix);
      if (state === null) return null;
      const key = buildRedisKeyCore(prefix, ver, "state", scope, state);
      const raw = await client.get(key);
      if (raw === null) return null;
      const bytes = decodeBase64Url(raw);
      if (bytes === null) {
        await client.del(key);
        return null;
      }
      try {
        return deps.decodeBin(bytes, scope, state);
      } catch {
        await client.del(key);
        return null;
      }
    },
    putBaseline: async (entry) => {
      const key = buildRedisKeyCore(prefix, entry.protocolVer, "state", entry.scope, entry.stateDigest);
      await client.set(key, encodeBase64Url(deps.encodeBin(entry)));
      if (ttlSeconds !== undefined && ttlSeconds > 0) await client.expire(key, ttlSeconds);
      await client.sadd(scopeSetKey(entry.protocolVer), entry.scope);
      await client.sadd(stateSetKey(entry.protocolVer, entry.scope), entry.stateDigest);
    },
    getScopeMeta: async (ver, scopeOrPrefix) => {
      const scope = await resolveIndexHit(client, scopeSetKey(ver), scopeOrPrefix);
      if (scope === null) return null;
      const raw = await client.get(buildRedisKeyCore(prefix, ver, "scope", scope));
      return raw !== null ? deps.parseScopeMeta(raw) : null;
    },
    putScopeMeta: async (ver, scope, meta) => {
      const key = buildRedisKeyCore(prefix, ver, "scope", scope);
      await client.set(key, JSON.stringify(meta));
      if (ttlSeconds !== undefined && ttlSeconds > 0) await client.expire(key, ttlSeconds);
      await client.sadd(scopeSetKey(ver), scope);
    },
  };
}

function createRedisIntents(client: RedisClientAdapter, prefix: string, ttlSeconds: number | undefined, deps: RedisStoreDeps): IntentStore {
  return {
    getIntent: async (ver, scope, opId) => {
      const raw = await client.get(buildRedisKeyCore(prefix, ver, "intent", scope, opId));
      if (raw === null) return null;
      const bytes = decodeBase64Url(raw);
      return bytes !== null ? deps.decodeIntent(bytes) : null;
    },
    putIntentPending: async (record) => {
      const key = buildRedisKeyCore(prefix, record.protocolVer, "intent", record.scope, record.opId);
      const claim = await client.incr(`${key}:claim`);
      if (ttlSeconds !== undefined && ttlSeconds > 0) await client.expire(`${key}:claim`, ttlSeconds);
      if (claim !== 1) return false;
      await client.set(key, encodeBase64Url(deps.encodeIntent(record)));
      if (ttlSeconds !== undefined && ttlSeconds > 0) await client.expire(key, ttlSeconds);
      return true;
    },
    finalizeIntent: async (ver, scope, opId, update) => {
      const key = buildRedisKeyCore(prefix, ver, "intent", scope, opId);
      const raw = await client.get(key);
      if (raw === null) return;
      const bytes = decodeBase64Url(raw);
      if (bytes === null) return;
      const updated = { ...deps.decodeIntent(bytes), ...update };
      await client.set(key, encodeBase64Url(deps.encodeIntent(updated)));
      if (ttlSeconds !== undefined && ttlSeconds > 0) await client.expire(key, ttlSeconds);
    },
  };
}

export function createRedisStoreCore(options: RedisStoreOptions | undefined, deps: RedisStoreDeps): StoreBundle {
  const client = options?.client ?? defaultClientAdapter(options?.url);
  const prefix = options?.keyPrefix ?? "dyffr";
  const ttlSeconds = options?.ttlSeconds;
  const ver = options?.protocolVer ?? PROTOCOL_VERSION;
  const fallbackCrypto = {
    hmac: (val: string, fieldPath?: string): string =>
      `hmac:${encodeBase64Url(blake3Digest(encodeUtf8(`dyffr:v${String(ver)}:${fieldPath ?? ""}\0${val}`), 16))}`,
  };
  return {
    baselines: createRedisBaselines(client, prefix, ttlSeconds, deps),
    intents: createRedisIntents(client, prefix, ttlSeconds, deps),
    crypto: options?.crypto ?? fallbackCrypto,
  };
}
