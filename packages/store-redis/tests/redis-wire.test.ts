import { describe, expect, test } from "bun:test";
import { PROTOCOL_VERSION } from "@dyffr/contracts";
import { createRedisStore } from "../src/index";

interface RespReplyArgs {
  readonly kv: Map<string, string>;
  readonly sets: Map<string, Set<string>>;
}

function bulk(value: string | null): string {
  return value === null ? "$-1\r\n" : `$${value.length}\r\n${value}\r\n`;
}

function arrayReply(items: readonly string[]): string {
  return `*${items.length}\r\n${items.map((item) => bulk(item)).join("")}`;
}

function parseCommands(raw: string): { commands: string[][]; rest: string } {
  const commands: string[][] = [];
  let pos = 0;
  while (pos < raw.length && raw[pos] === "*") {
    const lineEnd = raw.indexOf("\r\n", pos);
    if (lineEnd === -1) break;
    const count = Number(raw.slice(pos + 1, lineEnd));
    let cursor = lineEnd + 2;
    const args: string[] = [];
    let complete = true;
    for (let i = 0; i < count; i += 1) {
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
}

const HELLO_PROTO2_MAP =
  "%6\r\n$6\r\nserver\r\n$5\r\nredis\r\n$7\r\nversion\r\n$5\r\n7.0.0\r\n$5\r\nproto\r\n:2\r\n" +
  "$2\r\nid\r\n:0\r\n$4\r\nmode\r\n$10\r\nstandalone\r\n$4\r\nrole\r\n$6\r\nmaster\r\n";

function handleKeyCommand(state: RespReplyArgs, cmd: string, args: readonly string[], key: string): string | null {
  switch (cmd) {
    case "GET":
      return bulk(state.kv.get(key) ?? null);
    case "SET": {
      if (args.includes("NX") && state.kv.has(key)) return bulk(null);
      state.kv.set(key, args[2] ?? "");
      return "+OK\r\n";
    }
    case "DEL":
      return `:${state.kv.delete(key) ? 1 : 0}\r\n`;
    case "EXPIRE":
      return ":1\r\n";
    default:
      return null;
  }
}

function handleCollectionCommand(state: RespReplyArgs, cmd: string, args: readonly string[], key: string): string | null {
  switch (cmd) {
    case "SADD": {
      const set = state.sets.get(key) ?? new Set<string>();
      set.add(args[2] ?? "");
      state.sets.set(key, set);
      return ":1\r\n";
    }
    case "SREM": {
      const removed = state.sets.get(key)?.delete(args[2] ?? "");
      return `:${removed === true ? 1 : 0}\r\n`;
    }
    case "SMEMBERS":
      return arrayReply([...(state.sets.get(key) ?? [])]);
    case "EVAL": {
      const numKeys = Number(args[2] ?? 0);
      const target = args[3] ?? "";
      const argv = args.slice(3 + numKeys);
      if (state.kv.get(target) === argv[0]) {
        state.kv.set(target, argv[1] ?? "");
        return "+OK\r\n";
      }
      return bulk(null);
    }
    default:
      return null;
  }
}

function handleCommand(state: RespReplyArgs, args: readonly string[]): string {
  const cmd = (args[0] ?? "").toUpperCase();
  if (cmd === "HELLO") return HELLO_PROTO2_MAP;
  const key = args[1] ?? "";
  return handleKeyCommand(state, cmd, args, key) ?? handleCollectionCommand(state, cmd, args, key) ?? "+OK\r\n";
}

function startRespServer(): { url: string; stop: () => void } {
  const state: RespReplyArgs = { kv: new Map(), sets: new Map() };
  const partials = new Map<unknown, string>();
  const decoder = new TextDecoder();
  const server = Bun.listen({
    hostname: "127.0.0.1",
    port: 0,
    socket: {
      data(socket, data) {
        const raw = (partials.get(socket) ?? "") + decoder.decode(data);
        const { commands, rest } = parseCommands(raw);
        partials.set(socket, rest);
        let out = "";
        for (const args of commands) out += handleCommand(state, args);
        if (out.length > 0) socket.write(out);
      },
    },
  });
  return { url: `redis://127.0.0.1:${server.port}`, stop: () => server.stop() };
}

describe("@dyffr/store-redis default wire adapter", () => {
  test("[DIST-001] drives baselines, scope metadata, and CAS intents over live RESP", async () => {
    const server = startRespServer();
    try {
      const store = createRedisStore({ url: server.url, ttlSeconds: 60, crypto: { hmac: (v) => `h:${v}` } });
      const scope = "k7m2p9x1abcdefgh";
      const state = "m3b8x2v9abcdefgh12345w";
      await store.baselines.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: state, cas: "v1", entities: [{ id: "1" }] });
      expect((await store.baselines.getBaseline(PROTOCOL_VERSION, scope, state))?.entities.map((e) => e["id"])).toStrictEqual(["1"]);
      expect((await store.baselines.getBaseline(PROTOCOL_VERSION, scope.slice(0, 8), state.slice(0, 8)))?.cas).toBe("v1");
      expect(await store.baselines.getBaseline(PROTOCOL_VERSION, "ghostscopecount", state)).toBeNull();
      await store.baselines.putScopeMeta(PROTOCOL_VERSION, scope, {
        scope,
        command: "orders",
        canonical_filters: { tier: "vip" },
        authz_identity: "staff",
        schema_hash: "sh-1",
        known_fields: {},
      });
      expect((await store.baselines.getScopeMeta(PROTOCOL_VERSION, scope.slice(0, 8)))?.command).toBe("orders");
      const intents = store.intents;
      if (intents === null) throw new TypeError("redis store missing intents");
      const record = {
        protocolVer: PROTOCOL_VERSION,
        scope,
        opId: "op-wire",
        status: "PENDING" as const,
        expectedCas: null,
        leaseExpiresAtMs: Date.now() + 1000,
      };
      expect(await intents.putIntentPending(record)).toBe(true);
      expect(await intents.putIntentPending(record)).toBe(false);
      await intents.finalizeIntent(PROTOCOL_VERSION, scope, "op-wire", { status: "COMMITTED", resultToken: "tok" });
      expect((await intents.getIntent(PROTOCOL_VERSION, scope, "op-wire"))?.status).toBe("COMMITTED");
    } finally {
      server.stop();
    }
  });
});
