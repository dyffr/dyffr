import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { type JsonValue, PROTOCOL_VERSION, encodeBase64Url, encodeUtf8, isJsonArray, isJsonObject, parseJsonValue } from "@dyffr/contracts";
import { buildRedisKey, createRedisStore } from "../src/index";
type RedisClientAdapter = NonNullable<import("../src/index").RedisStoreOptions["client"]>;

function expectRedisVectorKey(item: JsonValue): void {
  if (!isJsonObject(item)) return;
  const { prefix, ver, kind, scope: sc, subKey, expected } = item;
  if (typeof prefix !== "string" || typeof ver !== "number" || ver !== 1) return;
  if (kind !== "scope" && kind !== "state" && kind !== "intent") return;
  if (typeof sc !== "string" || typeof expected !== "string") return;
  expect(buildRedisKey(prefix, ver, kind, sc, typeof subKey === "string" ? subKey : undefined)).toBe(expected);
}

function expectCoreV1RedisKeyVectors(vec: JsonValue): void {
  if (vec === null || !isJsonObject(vec)) throw new TypeError("invalid core-v1 storeKeys vectors");
  const storeKeys = vec["storeKeys"] ?? null;
  if (storeKeys === null || !isJsonObject(storeKeys)) throw new TypeError("missing storeKeys vectors");
  const redisKeys = storeKeys["redis"] ?? null;
  if (redisKeys === null || !isJsonArray(redisKeys)) throw new TypeError("missing redis key vectors");
  for (const item of redisKeys) expectRedisVectorKey(item);
}

describe("@dyffr/store-redis", () => {
  test("[DIST-001] atomic setNx race, corrupt payload purge, prefix collision, and core-v1 key parity", async () => {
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
    const stateKey = buildRedisKey("dyffr", PROTOCOL_VERSION, "state", scope, state);
    kv.set(stateKey, "AAAA");
    expect(await store.baselines.getBaseline(PROTOCOL_VERSION, scope, state)).toBeNull();
    expect(kv.has(stateKey)).toBe(false);
    expect(sets.get(`dyffr:v1:states:${scope}`)?.has(state)).toBe(false);

    const state2 = "m3b8x2v9zzzzzzzz12345w";
    await store.baselines.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: state, cas: "v1", entities: [{ id: "1" }] });
    await store.baselines.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: state2, cas: "v2", entities: [{ id: "2" }] });
    expect(await store.baselines.getBaseline(PROTOCOL_VERSION, scope.slice(0, 8), state.slice(0, 8))).toBeNull();

    const vec = parseJsonValue(readFileSync(resolve(process.cwd(), "spec/v1/vectors/core-v1.json"), "utf8"));
    expectCoreV1RedisKeyVectors(vec);

    const wins = await Promise.all(
      Array.from({ length: 8 }, () =>
        store.intents?.putIntentPending({
          protocolVer: PROTOCOL_VERSION,
          scope,
          opId: "op-1",
          status: "PENDING",
          expectedCas: null,
          leaseExpiresAtMs: Date.now() + 1000,
        }),
      ),
    );
    expect(wins.filter((w) => w === true).length).toBe(1);
    expect(wins.filter((w) => w === false).length).toBe(7);
  });
});
