import { describe, expect, test } from "bun:test";
import { type JsonValue, PROTOCOL_VERSION, isJsonArray, isJsonObject } from "@dyffr/contracts";
import { runBaselineStoreContract, runIntentStoreContract } from "../../../scripts/store-contract";
import { loadCoreVectors, makeMockCrypto } from "../../../scripts/test-helpers";
import { buildRedisKey, createRedisStore } from "../src/index";

type RedisClientAdapter = NonNullable<import("../src/index").RedisStoreOptions["client"]>;

function makeMockRedis(opts: { withSetNx: boolean; withEval: boolean }): RedisClientAdapter & {
  readonly kv: Map<string, string>;
  readonly sets: Map<string, Set<string>>;
  readonly ttls: Map<string, number>;
  evals: number;
} {
  const kv = new Map<string, string>();
  const sets = new Map<string, Set<string>>();
  const ttls = new Map<string, number>();
  const client: RedisClientAdapter & { kv: Map<string, string>; sets: Map<string, Set<string>>; ttls: Map<string, number>; evals: number } =
    {
      kv,
      sets,
      ttls,
      evals: 0,
      get: async (k) => kv.get(k) ?? null,
      set: async (k, v) => {
        kv.set(k, v);
        return "OK";
      },
      del: async (k) => (kv.delete(k) ? 1 : 0),
      expire: async (k, sec) => {
        ttls.set(k, sec);
        return 1;
      },
      sadd: async (k, m) => {
        const s = sets.get(k) ?? new Set<string>();
        s.add(m);
        sets.set(k, s);
        return 1;
      },
      srem: async (k, m) => (sets.get(k)?.delete(m) ? 1 : 0),
      smembers: async (k) => [...(sets.get(k) ?? [])],
    };
  if (opts.withSetNx) {
    client.setNx = async (k, v, ttl) => {
      if (kv.has(k)) return false;
      kv.set(k, v);
      if (ttl !== undefined) ttls.set(k, ttl);
      return true;
    };
  }
  if (opts.withEval) {
    client.eval = async (_script, keys, argv) => {
      const key = keys[0];
      if (key === undefined) return "NOSCRIPT";
      if (kv.get(key) === argv[0]) {
        if (argv[1] !== undefined) kv.set(key, argv[1]);
        client.evals++;
        return "OK";
      }
      return "BUSY";
    };
  }
  return client;
}

function startRespServer(): { url: string; stop: () => void } {
  const kv = new Map<string, string>();
  const sets = new Map<string, Set<string>>();
  const partials = new Map<unknown, string>();
  const decoder = new TextDecoder();
  const bulk = (v: string | null): string => (v === null ? "$-1\r\n" : `$${v.length}\r\n${v}\r\n`);
  const parseCommands = (raw: string): { commands: string[][]; rest: string } => {
    const commands: string[][] = [];
    let pos = 0;
    while (pos < raw.length && raw[pos] === "*") {
      const lineEnd = raw.indexOf("\r\n", pos);
      if (lineEnd === -1) break;
      const count = Number(raw.slice(pos + 1, lineEnd));
      let cursor = lineEnd + 2;
      const args: string[] = [];
      let complete = true;
      for (let i = 0; i < count; i++) {
        const dollarEnd = raw.indexOf("\r\n", cursor);
        if (dollarEnd === -1) {
          complete = false;
          break;
        }
        const len = Number(raw.slice(cursor + 1, dollarEnd));
        const end = dollarEnd + 2 + len;
        if (end + 2 > raw.length) {
          complete = false;
          break;
        }
        args.push(raw.slice(dollarEnd + 2, end));
        cursor = end + 2;
      }
      if (!complete) break;
      commands.push(args);
      pos = cursor;
    }
    return { commands, rest: pos === 0 ? raw : raw.slice(pos) };
  };
  const HELLO =
    "%6\r\n$6\r\nserver\r\n$5\r\nredis\r\n$7\r\nversion\r\n$5\r\n7.0.0\r\n$5\r\nproto\r\n:2\r\n$2\r\nid\r\n:0\r\n$4\r\nmode\r\n$10\r\nstandalone\r\n$4\r\nrole\r\n$6\r\nmaster\r\n";
  const fallbackReply = (): string => "+OK\r\n";
  const handlers = new Map<string, (args: readonly string[]) => string>();
  handlers.set("HELLO", () => HELLO);
  handlers.set("GET", (args) => bulk(kv.get(args[1] ?? "") ?? null));
  handlers.set("SET", (args) => {
    const key = args[1] ?? "";
    if (args.includes("NX") && kv.has(key)) return bulk(null);
    kv.set(key, args[2] ?? "");
    return "+OK\r\n";
  });
  handlers.set("DEL", (args) => `:${kv.delete(args[1] ?? "") ? 1 : 0}\r\n`);
  handlers.set("EXPIRE", () => ":1\r\n");
  handlers.set("SADD", (args) => {
    const key = args[1] ?? "";
    const members = sets.get(key) ?? new Set<string>();
    members.add(args[2] ?? "");
    sets.set(key, members);
    return ":1\r\n";
  });
  handlers.set("SREM", (args) => `:${sets.get(args[1] ?? "")?.delete(args[2] ?? "") ? 1 : 0}\r\n`);
  handlers.set("SMEMBERS", (args) => {
    const items = [...(sets.get(args[1] ?? "") ?? [])];
    return `*${items.length}\r\n${items.map((x) => bulk(x)).join("")}`;
  });
  handlers.set("EVAL", (args) => {
    const numKeys = Number(args[2] ?? 0);
    const target = args[3] ?? "";
    const argv = args.slice(3 + numKeys);
    if (kv.get(target) === argv[0]) {
      kv.set(target, argv[1] ?? "");
      return "+OK\r\n";
    }
    return bulk(null);
  });
  const handle = (args: readonly string[]): string => {
    const handler = handlers.get((args[0] ?? "").toUpperCase());
    return handler === undefined ? fallbackReply() : handler(args);
  };
  const server = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(socket, data) {
        const { commands, rest } = parseCommands((partials.get(socket) ?? "") + decoder.decode(data));
        partials.set(socket, rest);
        const out = commands.map(handle).join("");
        if (out.length > 0) socket.write(out);
      },
    },
  });
  return { url: `redis://127.0.0.1:${server.port}`, stop: () => server.stop() };
}

const mockCrypto = makeMockCrypto("redis-test");

runBaselineStoreContract("Redis mock", async () => {
  const client = makeMockRedis({ withSetNx: true, withEval: true });
  const store = createRedisStore({ client, ttlSeconds: 60, crypto: mockCrypto });
  return {
    baselines: store.baselines,
    corruptBaseline: async (scope, state) => {
      client.kv.set(buildRedisKey("dyffr", PROTOCOL_VERSION, "state", scope, state), "AAAA");
    },
  };
});

runIntentStoreContract("Redis mock (setNx+eval)", async () => {
  const intents = createRedisStore({
    client: makeMockRedis({ withSetNx: true, withEval: true }),
    ttlSeconds: 60,
    crypto: mockCrypto,
  }).intents;
  if (intents === null) throw new TypeError("redis store missing intent WAL");
  return { intents };
});

runIntentStoreContract("Redis mock (get/set fallback)", async () => {
  const intents = createRedisStore({
    client: makeMockRedis({ withSetNx: false, withEval: false }),
    ttlSeconds: 60,
    crypto: mockCrypto,
  }).intents;
  if (intents === null) throw new TypeError("redis store missing intent WAL");
  return { intents };
});

function loadRedisKeyVectors(): readonly JsonValue[] {
  const vec = loadCoreVectors();
  const storeKeyVec = vec["storeKeys"];
  const redisKeys = storeKeyVec !== undefined && isJsonObject(storeKeyVec) ? storeKeyVec["redis"] : undefined;
  if (redisKeys === undefined || !isJsonArray(redisKeys)) throw new TypeError("missing redis key vectors");
  return redisKeys;
}

function redisKeyFromVector(item: JsonValue): { key: string; expected: string } | null {
  if (!isJsonObject(item)) return null;
  const { prefix, ver, kind, scope, subKey, expected } = item;
  if (
    typeof prefix === "string" &&
    ver === 1 &&
    (kind === "scope" || kind === "state" || kind === "intent") &&
    typeof scope === "string" &&
    typeof expected === "string"
  ) {
    const sub = typeof subKey === "string" ? subKey : undefined;
    return { key: buildRedisKey(prefix, ver, kind, scope, sub), expected };
  }
  return null;
}

const wireHarness = async () => {
  const server = startRespServer();
  const store = createRedisStore({ url: server.url, ttlSeconds: 60, crypto: mockCrypto });
  const intents = store.intents;
  if (intents === null) throw new TypeError("redis store missing intent WAL");
  return { baselines: store.baselines, intents, cleanup: async () => server.stop() };
};
runBaselineStoreContract("Redis RESP wire", wireHarness);
runIntentStoreContract("Redis RESP wire", wireHarness);

describe("@dyffr/store-redis", () => {
  test("[DIST-001] enforces TTLs, set cleanup on corrupt reads, eval CAS fallback, lazy url, and core-v1 key parity", async () => {
    const client = makeMockRedis({ withSetNx: true, withEval: true });
    const store = createRedisStore({ client, ttlSeconds: 60, crypto: mockCrypto });
    const scope = "k7m2p9x1abcdefgh123456";
    const state = "m3b8x2v9abcdefgh12345w";
    await store.baselines.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: state, cas: "v1", entities: [{ id: "1" }] });
    expect(client.ttls.get(`dyffr:v1:states:${scope}`)).toBe(60);

    const stateKey = buildRedisKey("dyffr", PROTOCOL_VERSION, "state", scope, state);
    client.kv.set(stateKey, "!!not-base64!!");
    expect(await store.baselines.getBaseline(PROTOCOL_VERSION, scope, state)).toBeNull();
    expect(client.kv.has(stateKey)).toBe(false);
    expect(client.sets.get(`dyffr:v1:states:${scope}`)?.has(state)).toBe(false);

    for (const item of loadRedisKeyVectors()) {
      const vector = redisKeyFromVector(item);
      if (vector !== null) expect(vector.key).toBe(vector.expected);
    }
    expect(buildRedisKey("dyffr", PROTOCOL_VERSION, "intent", "scopescope", "op-1")).toBe("dyffr:v1:intent:scopescope:op-1");

    const intents = store.intents;
    if (intents === null) throw new TypeError("redis store missing intent WAL");
    await intents.putIntentPending({
      protocolVer: PROTOCOL_VERSION,
      scope,
      opId: "op-eval",
      status: "PENDING",
      expectedCas: null,
      leaseExpiresAtMs: Date.now() + 1000,
    });
    await intents.finalizeIntent(PROTOCOL_VERSION, scope, "op-eval", { status: "COMMITTED", resultFrameText: "@x" });
    expect(client.evals).toBe(1);

    const busyClient = makeMockRedis({ withSetNx: true, withEval: true });
    busyClient.eval = async () => "BUSY";
    const busyStore = createRedisStore({ client: busyClient, crypto: mockCrypto });
    const busyIntents = busyStore.intents;
    if (busyIntents === null) throw new TypeError("redis store missing intent WAL");
    await busyIntents.putIntentPending({
      protocolVer: PROTOCOL_VERSION,
      scope,
      opId: "op-busy",
      status: "PENDING",
      expectedCas: null,
      leaseExpiresAtMs: Date.now() + 1000,
    });
    await busyIntents.finalizeIntent(PROTOCOL_VERSION, scope, "op-busy", { status: "COMMITTED", resultToken: "tok" });
    expect((await busyIntents.getIntent(PROTOCOL_VERSION, scope, "op-busy"))?.status).toBe("PENDING");

    const lazy = createRedisStore({ url: "redis://127.0.0.1:1", crypto: mockCrypto });
    expect(lazy.baselines !== undefined && lazy.intents !== null).toBe(true);
  });
});
