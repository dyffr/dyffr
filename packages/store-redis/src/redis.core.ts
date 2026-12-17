import {
  type BaselineStore,
  type BinBaselineDeps,
  type IntentRecord,
  type IntentStore,
  type ProtocolVersion,
  type StoreBundle,
  StoreError,
  WIRE_PREFIX_CHARS,
  decodeBase64Url,
  encodeBase64Url,
  findUniquePrefixHit,
} from "@dyffr/contracts";
import { RedisClient } from "bun";
import type { RedisClientAdapter, RedisStoreOptions } from "./redis.types";

interface RedisIntentDeps {
  readonly encodeIntent: (record: IntentRecord) => Uint8Array;
  readonly decodeIntent: (bytes: Uint8Array) => IntentRecord;
}

type RedisStoreDeps = BinBaselineDeps & RedisIntentDeps;
const CAS_SET_LUA =
  'if redis.call("GET", KEYS[1]) == ARGV[1] then redis.call("SET", KEYS[1], ARGV[2]); if tonumber(ARGV[3]) > 0 then redis.call("EXPIRE", KEYS[1], tonumber(ARGV[3])) end; return "OK" else return nil end';

function defaultClientAdapter(url?: string): RedisClientAdapter {
  const client = url !== undefined ? new RedisClient(url) : Bun.redis;
  return {
    get: (key) => client.get(key),
    set: (key, value) => client.set(key, value),
    setNx: async (key, value, ttlSeconds) => {
      const args: string[] = ttlSeconds !== undefined && ttlSeconds > 0 ? [key, value, "EX", String(ttlSeconds), "NX"] : [key, value, "NX"];
      const res: string | null = await client.send("SET", args);
      return res === "OK";
    },
    del: (key) => client.del(key),
    expire: (key, seconds) => client.expire(key, seconds),
    sadd: (key, member) => client.sadd(key, member),
    srem: (key, member) => client.srem(key, member),
    smembers: (key) => client.smembers(key),
    eval: async (script, keys, args): Promise<string | null> => await client.send("EVAL", [script, String(keys.length), ...keys, ...args]),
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
      if (raw === null) {
        await client.srem(stateSetKey(ver, scope), state);
        return null;
      }
      const bytes = decodeBase64Url(raw);
      if (bytes === null) {
        await client.del(key);
        await client.srem(stateSetKey(ver, scope), state);
        return null;
      }
      return deps.decodeVerified(bytes, scope, state, async () => {
        await client.del(key);
        await client.srem(stateSetKey(ver, scope), state);
      });
    },
    putBaseline: async (entry) => {
      const key = buildRedisKeyCore(prefix, entry.protocolVer, "state", entry.scope, entry.stateDigest);
      await client.set(key, encodeBase64Url(deps.encodeBin({ ...entry, createdAtMs: entry.createdAtMs ?? Date.now() })));
      await client.sadd(scopeSetKey(entry.protocolVer), entry.scope);
      await client.sadd(stateSetKey(entry.protocolVer, entry.scope), entry.stateDigest);
      if (ttlSeconds !== undefined && ttlSeconds > 0) {
        await client.expire(key, ttlSeconds);
        await client.expire(scopeSetKey(entry.protocolVer), ttlSeconds);
        await client.expire(stateSetKey(entry.protocolVer, entry.scope), ttlSeconds);
      }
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
      await client.sadd(scopeSetKey(ver), scope);
      if (ttlSeconds !== undefined && ttlSeconds > 0) {
        await client.expire(key, ttlSeconds);
        await client.expire(scopeSetKey(ver), ttlSeconds);
      }
    },
  };
}

function createRedisIntents(client: RedisClientAdapter, prefix: string, ttlSeconds: number | undefined, deps: RedisStoreDeps): IntentStore {
  return {
    getIntent: async (ver, scope, opId) => {
      const raw = await client.get(buildRedisKeyCore(prefix, ver, "intent", scope, opId));
      if (raw === null) return null;
      const bytes = decodeBase64Url(raw);
      if (bytes === null) throw new StoreError("CORRUPT_RECORD", `Corrupt base64 intent record for "${opId}"`);
      const record = deps.decodeIntent(bytes);
      if (record.protocolVer !== ver || record.scope !== scope || record.opId !== opId) {
        throw new StoreError("CORRUPT_RECORD", `DYFI metadata mismatch for opId "${opId}"`);
      }
      return record;
    },
    putIntentPending: async (record) => {
      const key = buildRedisKeyCore(prefix, record.protocolVer, "intent", record.scope, record.opId);
      const encoded = encodeBase64Url(deps.encodeIntent(record));
      if (client.setNx !== undefined) return client.setNx(key, encoded, ttlSeconds);
      const prev = fallbackLocks.get(key) ?? Promise.resolve();
      const task = prev.then(async (): Promise<boolean> => {
        const existing = await client.get(key);
        if (existing !== null) return false;
        await client.set(key, encoded);
        if (ttlSeconds !== undefined && ttlSeconds > 0) await client.expire(key, ttlSeconds);
        return true;
      });
      const derived = task.then(
        () => undefined,
        () => undefined,
      );
      fallbackLocks.set(key, derived);
      void derived.finally(() => {
        if (fallbackLocks.get(key) === derived) fallbackLocks.delete(key);
      });
      return task;
    },
    finalizeIntent: async (ver, scope, opId, update) => {
      const key = buildRedisKeyCore(prefix, ver, "intent", scope, opId);
      for (let attempt = 0; attempt < 3; attempt++) {
        const raw = await client.get(key);
        if (raw === null) return;
        const bytes = decodeBase64Url(raw);
        if (bytes === null) return;
        const current = deps.decodeIntent(bytes);
        if (current.status === "COMMITTED" || current.status === "ABORTED") return;
        const nextRaw = encodeBase64Url(deps.encodeIntent({ ...current, ...update }));
        if (client.eval !== undefined) {
          const swapped = await client.eval(CAS_SET_LUA, [key], [raw, nextRaw, String(ttlSeconds ?? 0)]);
          if (swapped === "OK") return;
          continue;
        }
        await client.set(key, nextRaw);
        if (ttlSeconds !== undefined && ttlSeconds > 0) await client.expire(key, ttlSeconds);
        return;
      }
    },
  };
}

const fallbackLocks = new Map<string, Promise<void>>();

export function createRedisStoreCore(options: RedisStoreOptions, deps: RedisStoreDeps): StoreBundle {
  const client = options?.client ?? defaultClientAdapter(options?.url);
  const prefix = options?.keyPrefix ?? "dyffr";
  const ttlSeconds = options?.ttlSeconds;
  return {
    baselines: createRedisBaselines(client, prefix, ttlSeconds, deps),
    intents: createRedisIntents(client, prefix, ttlSeconds, deps),
    crypto: options.crypto,
  };
}
