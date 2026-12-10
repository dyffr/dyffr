import { describe, expect, test } from "bun:test";
import { PROTOCOL_VERSION } from "@dyffr/contracts";
import { buildRedisKey, createRedisStore } from "../src/index";
import type { RedisClientAdapter } from "../src/redis.types";

describe("@dyffr/store-redis", () => {
  test("atomic setNx intents, prefix baseline lookup, and HMAC-SHA256", async () => {
    const kv = new Map<string, string>();
    const sets = new Map<string, Set<string>>();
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
      expire: async () => 1,
      sadd: async (k, m) => {
        const s = sets.get(k) ?? new Set();
        s.add(m);
        sets.set(k, s);
        return 1;
      },
      smembers: async (k) => [...(sets.get(k) ?? [])],
    };
    const store = createRedisStore({ client });
    const scope = "k7m2p9x1abcdefgh123456";
    const state = "m3b8x2v9abcdefgh12345w";
    expect(buildRedisKey("dyffr", PROTOCOL_VERSION, "scope", scope)).toBe(`dyffr:v1:scope:${scope}`);
    await store.baselines.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: state, cas: "v1", entities: [{ id: "1" }] });
    expect((await store.baselines.getBaseline(PROTOCOL_VERSION, scope.slice(0, 8), state.slice(0, 8)))?.cas).toBe("v1");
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
    expect(store.crypto.hmac("secret").length).toBe(27);
  });
});
