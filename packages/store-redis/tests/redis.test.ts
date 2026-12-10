import { describe, expect, test } from "bun:test";
import { PROTOCOL_VERSION, encodeBase64Url, encodeUtf8 } from "@dyffr/contracts";
import { buildRedisKey, createRedisStore } from "../src/index";
import type { RedisClientAdapter } from "../src/redis.types";

describe("@dyffr/store-redis", () => {
  test("atomic setNx intents, index srem pruning, TTL expiry, and shared fleet crypto", async () => {
    const kv = new Map<string, string>();
    const sets = new Map<string, Set<string>>();
    const ttls = new Map<string, number>();
    const client: RedisClientAdapter = {
      get: async (k) => kv.get(k) ?? null,
      set: async (k, v) => {
        kv.set(k, v);
        return "OK";
      },
      setNx: async (k, v) => {
        if (kv.has(k)) return false;
        kv.set(k, v);
        return true;
      },
      del: async (k) => (kv.delete(k) ? 1 : 0),
      expire: async (k, sec) => {
        ttls.set(k, sec);
        return 1;
      },
      sadd: async (k, m) => {
        const s = sets.get(k) ?? new Set();
        s.add(m);
        sets.set(k, s);
        return 1;
      },
      srem: async (k, m) => (sets.get(k)?.delete(m) ? 1 : 0),
      smembers: async (k) => [...(sets.get(k) ?? [])],
    };
    const crypto = { hmac: (v: string): string => `hmac:${encodeBase64Url(encodeUtf8(v))}` };
    const store = createRedisStore({ client, ttlSeconds: 60, crypto });
    const scope = "k7m2p9x1abcdefgh123456";
    const state = "m3b8x2v9abcdefgh12345w";
    expect(buildRedisKey("dyffr", PROTOCOL_VERSION, "scope", scope)).toBe(`dyffr:v1:scope:${scope}`);
    await store.baselines.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: state, cas: "v1", entities: [{ id: "1" }] });
    expect(ttls.get(`dyffr:v1:states:${scope}`)).toBe(60);
    expect((await store.baselines.getBaseline(PROTOCOL_VERSION, scope.slice(0, 8), state.slice(0, 8)))?.cas).toBe("v1");
    kv.delete(buildRedisKey("dyffr", PROTOCOL_VERSION, "state", scope, state));
    expect(await store.baselines.getBaseline(PROTOCOL_VERSION, scope, state)).toBeNull();
    expect(sets.get(`dyffr:v1:states:${scope}`)?.has(state)).toBe(false);
    expect(
      await store.intents?.putIntentPending({
        protocolVer: PROTOCOL_VERSION,
        scope,
        opId: "op-1",
        status: "PENDING",
        expectedCas: null,
        leaseExpiresAtMs: Date.now() + 1000,
      }),
    ).toBe(true);
    expect(
      await store.intents?.putIntentPending({
        protocolVer: PROTOCOL_VERSION,
        scope,
        opId: "op-1",
        status: "PENDING",
        expectedCas: null,
        leaseExpiresAtMs: Date.now() + 1000,
      }),
    ).toBe(false);
  });
});
