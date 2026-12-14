import { describe, expect, test } from "bun:test";
import { PROTOCOL_VERSION } from "@dyffr/contracts";
import { buildRedisKey, createRedisStore } from "../src/index";
type RedisClientAdapter = NonNullable<import("../src/index").RedisStoreOptions["client"]>;

interface RecordedRedis {
  readonly kv: Map<string, string>;
  readonly sets: Map<string, Set<string>>;
  readonly expires: string[];
  evals: number;
}

function makeClient(opts: { withSetNx: boolean; withEval: boolean }): RedisClientAdapter & { recorded: RecordedRedis } {
  const recorded: RecordedRedis = { kv: new Map(), sets: new Map(), expires: [], evals: 0 };
  const base: RedisClientAdapter = {
    get: async (k) => recorded.kv.get(k) ?? null,
    set: async (k, v) => {
      recorded.kv.set(k, v);
      return "OK";
    },
    del: async (k) => (recorded.kv.delete(k) ? 1 : 0),
    expire: async (k) => {
      recorded.expires.push(k);
      return 1;
    },
    sadd: async (k, m) => {
      const s = recorded.sets.get(k) ?? new Set();
      s.add(m);
      recorded.sets.set(k, s);
      return 1;
    },
    srem: async (k, m) => (recorded.sets.get(k)?.delete(m) ? 1 : 0),
    smembers: async (k) => [...(recorded.sets.get(k) ?? [])],
  };
  const withSetNx = opts.withSetNx
    ? {
        setNx: async (k: string, v: string, ttl?: number): Promise<boolean> => {
          if (recorded.kv.has(k)) return false;
          recorded.kv.set(k, v);
          if (ttl !== undefined) recorded.expires.push(k);
          return true;
        },
      }
    : {};
  const withEval = opts.withEval
    ? {
        eval: async (_script: string, keys: readonly string[], argv: readonly string[]): Promise<string> => {
          const key = keys[0];
          if (key === undefined) return "NOSCRIPT";
          if (recorded.kv.get(key) === argv[0]) {
            const nextRaw = argv[1];
            if (nextRaw !== undefined) recorded.kv.set(key, nextRaw);
            recorded.evals++;
            return "OK";
          }
          return "BUSY";
        },
      }
    : {};
  return { ...base, ...withSetNx, ...withEval, recorded };
}

describe("@dyffr/store-redis adapter edge paths", () => {
  test("[DIST-001] expires keys when ttl is configured and round-trips scope metadata", async () => {
    const client = makeClient({ withSetNx: true, withEval: true });
    const store = createRedisStore({ client, ttlSeconds: 120, crypto: { hmac: (v) => `h:${v}` } });
    await store.baselines.putBaseline({
      protocolVer: PROTOCOL_VERSION,
      scope: "k7m2p9x1abcdefgh",
      stateDigest: "m3b8x2v9abcdefgh12345w",
      cas: "v1",
      entities: [],
    });
    expect(client.recorded.expires.length).toBeGreaterThanOrEqual(2);
    await store.baselines.putScopeMeta(PROTOCOL_VERSION, "k7m2p9x1abcdefgh", {
      scope: "k7m2p9x1abcdefgh",
      command: "orders",
      canonical_filters: { tier: "vip" },
      authz_identity: "staff",
      schema_hash: "sh-1",
      known_fields: {},
    });
    expect(client.recorded.expires.length).toBeGreaterThanOrEqual(4);
    const meta = await store.baselines.getScopeMeta(PROTOCOL_VERSION, "k7m2p9x1abcdefgh");
    expect(meta?.canonical_filters).toStrictEqual({ tier: "vip" });
    expect(meta?.command).toBe("orders");
    expect(await store.baselines.getScopeMeta(PROTOCOL_VERSION, "unknown")).toBeNull();
  });

  test("falls back to get/set intent writes when setNx is unavailable", async () => {
    const client = makeClient({ withSetNx: false, withEval: true });
    const store = createRedisStore({ client, crypto: { hmac: (v) => `h:${v}` } });
    const intents = store.intents;
    if (intents === null) throw new TypeError("redis store missing intents");
    const record = {
      protocolVer: PROTOCOL_VERSION,
      scope: "k7m2p9x1abcdefgh",
      opId: "op-1",
      status: "PENDING" as const,
      expectedCas: "v1",
      leaseExpiresAtMs: Date.now() + 1000,
    };
    expect(await intents.putIntentPending(record)).toBe(true);
    expect(await intents.putIntentPending(record)).toBe(false);
    const got = await intents.getIntent(PROTOCOL_VERSION, "k7m2p9x1abcdefgh", "op-1");
    expect(got?.status).toBe("PENDING");
    await intents.finalizeIntent(PROTOCOL_VERSION, "k7m2p9x1abcdefgh", "op-1", { status: "COMMITTED", resultToken: "tok" });
    const finalized = await intents.getIntent(PROTOCOL_VERSION, "k7m2p9x1abcdefgh", "op-1");
    expect(finalized?.status).toBe("COMMITTED");
    await intents.finalizeIntent(PROTOCOL_VERSION, "k7m2p9x1abcdefgh", "op-404", { status: "COMMITTED" });
    expect(await intents.getIntent(PROTOCOL_VERSION, "k7m2p9x1abcdefgh", "op-404")).toBeNull();
  });

  test("uses CAS eval loop for finalization when available", async () => {
    const client = makeClient({ withSetNx: true, withEval: true });
    const store = createRedisStore({ client, crypto: { hmac: (v) => `h:${v}` } });
    const intents = store.intents;
    if (intents === null) throw new TypeError("redis store missing intents");
    await intents.putIntentPending({
      protocolVer: PROTOCOL_VERSION,
      scope: "k7m2p9x1abcdefgh",
      opId: "op-eval",
      status: "PENDING",
      expectedCas: null,
      leaseExpiresAtMs: Date.now() + 1000,
    });
    await intents.finalizeIntent(PROTOCOL_VERSION, "k7m2p9x1abcdefgh", "op-eval", { status: "COMMITTED", resultFrameText: "@x" });
    expect(client.recorded.evals).toBe(1);
    const finalized = await intents.getIntent(PROTOCOL_VERSION, "k7m2p9x1abcdefgh", "op-eval");
    expect(finalized?.status).toBe("COMMITTED");
    await intents.finalizeIntent(PROTOCOL_VERSION, "k7m2p9x1abcdefgh", "op-eval", { status: "ABORTED" });
    expect((await intents.getIntent(PROTOCOL_VERSION, "k7m2p9x1abcdefgh", "op-eval"))?.status).toBe("COMMITTED");
  });

  test("purges dangling and corrupt state keys during baseline reads", async () => {
    const client = makeClient({ withSetNx: true, withEval: true });
    const store = createRedisStore({ client, crypto: { hmac: (v) => `h:${v}` } });
    const scope = "k7m2p9x1abcdefgh123456";
    const state = "m3b8x2v9abcdefgh12345w";
    expect(await store.baselines.getBaseline(PROTOCOL_VERSION, scope, state)).toBeNull();
    const key = `dyffr:v1:state:${scope}:${state}`;
    client.recorded.kv.set(key, "!!not-base64!!");
    expect(await store.baselines.getBaseline(PROTOCOL_VERSION, scope, state)).toBeNull();
    expect(client.recorded.kv.has(key)).toBe(false);
    expect(await store.baselines.getBaseline(PROTOCOL_VERSION, "ghostscopecount99", state)).toBeNull();
  });

  test("exhausts the CAS eval loop on contention and falls back without eval", async () => {
    const client = makeClient({ withSetNx: true, withEval: true });
    client.eval = async () => "BUSY";
    const store = createRedisStore({ client, crypto: { hmac: (v) => `h:${v}` } });
    const intents = store.intents;
    if (intents === null) throw new TypeError("redis store missing intents");
    await intents.putIntentPending({
      protocolVer: PROTOCOL_VERSION,
      scope: "k7m2p9x1abcdefgh",
      opId: "op-busy",
      status: "PENDING",
      expectedCas: null,
      leaseExpiresAtMs: Date.now() + 1000,
    });
    await intents.finalizeIntent(PROTOCOL_VERSION, "k7m2p9x1abcdefgh", "op-busy", { status: "COMMITTED", resultToken: "tok" });
    expect((await intents.getIntent(PROTOCOL_VERSION, "k7m2p9x1abcdefgh", "op-busy"))?.status).toBe("PENDING");

    const plain = makeClient({ withSetNx: true, withEval: false });
    const ttlStore = createRedisStore({ client: plain, ttlSeconds: 60, crypto: { hmac: (v) => `h:${v}` } });
    const ttlIntents = ttlStore.intents;
    if (ttlIntents === null) throw new TypeError("redis store missing intents");
    await ttlIntents.putIntentPending({
      protocolVer: PROTOCOL_VERSION,
      scope: "k7m2p9x1abcdefgh",
      opId: "op-fallback",
      status: "PENDING",
      expectedCas: null,
      leaseExpiresAtMs: Date.now() + 1000,
    });
    await ttlIntents.finalizeIntent(PROTOCOL_VERSION, "k7m2p9x1abcdefgh", "op-fallback", { status: "COMMITTED", resultToken: "tok" });
    expect((await ttlIntents.getIntent(PROTOCOL_VERSION, "k7m2p9x1abcdefgh", "op-fallback"))?.status).toBe("COMMITTED");
    expect(plain.recorded.expires.length > 0).toBe(true);
  });

  test("builds the default client adapter lazily from a connection url", () => {
    const store = createRedisStore({ url: "redis://127.0.0.1:1", crypto: { hmac: (v) => `h:${v}` } });
    expect(store.baselines === undefined).toBe(false);
    expect(store.intents === null).toBe(false);
    expect(buildRedisKey("dyffr", PROTOCOL_VERSION, "intent", "scopescope", "op-1")).toBe("dyffr:v1:intent:scopescope:op-1");
  });
});
