import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PROTOCOL_VERSION, encodeUtf8, isJsonArray, isJsonObject, parseJsonValue } from "@dyffr/contracts";
import { buildS3ObjectKey, createS3Store } from "../src/index";

describe("@dyffr/store-s3", () => {
  test("[DIST-002] stores, prefix-resolves, degrades on ambiguous prefix, and purges corrupt S3 baselines", async () => {
    const objects = new Map<string, Uint8Array>();
    const store = createS3Store({
      bucket: "test",
      prefix: "dyffr",
      client: {
        getBytes: async (k) => objects.get(k) ?? null,
        getText: async (k) => {
          const v = objects.get(k);
          return v !== undefined ? new TextDecoder().decode(v) : null;
        },
        put: async (k, d) => {
          objects.set(k, typeof d === "string" ? encodeUtf8(d) : d);
        },
        del: async (k) => {
          objects.delete(k);
        },
        listKeys: async (p) => [...objects.keys()].filter((k) => k.startsWith(p)),
      },
    });
    const scope = "k7m2p9x1abcdefgh123456";
    const state = "m3b8x2v9abcdefgh12345w";
    const key = buildS3ObjectKey("dyffr", PROTOCOL_VERSION, scope, `${state}.bin`);
    await store.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: state, cas: "v1", entities: [{ id: "1" }] });
    expect((await store.getBaseline(PROTOCOL_VERSION, scope.slice(0, 8), state.slice(0, 8)))?.cas).toBe("v1");
    expect(key).toBe(`dyffr/states/1/${scope}/${state}.bin`);

    const vec = parseJsonValue(readFileSync(resolve(process.cwd(), "spec/v1/vectors/core-v1.json"), "utf8"));
    if (vec !== null && isJsonObject(vec)) {
      const storeKeys = vec["storeKeys"] ?? null;
      const s3Keys = storeKeys !== null && isJsonObject(storeKeys) ? (storeKeys["s3"] ?? null) : null;
      if (isJsonArray(s3Keys)) {
        for (const item of s3Keys) {
          if (!isJsonObject(item)) continue;
          const { prefix, ver, scope: sc, file, expected } = item;
          if (
            typeof prefix === "string" &&
            typeof ver === "number" &&
            ver === 1 &&
            typeof sc === "string" &&
            typeof file === "string" &&
            typeof expected === "string"
          ) {
            expect(buildS3ObjectKey(prefix, ver, sc, file)).toBe(expected);
          }
        }
      }
    }

    objects.set(key, new Uint8Array([0, 1, 2, 3]));
    expect(await store.getBaseline(PROTOCOL_VERSION, scope, state)).toBeNull();
    expect(objects.has(key)).toBe(false);

    const state2 = "m3b8x2v9zzzzzzzz12345w";
    await store.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: state, cas: "v1", entities: [{ id: "1" }] });
    await store.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: state2, cas: "v2", entities: [{ id: "2" }] });
    expect(await store.getBaseline(PROTOCOL_VERSION, scope.slice(0, 8), state.slice(0, 8))).toBeNull();
  });

  test("round-trips scope metadata and fails fast against an unusable endpoint", async () => {
    const objects = new Map<string, Uint8Array>();
    const store = createS3Store({
      bucket: "test",
      prefix: "dyffr",
      client: {
        getBytes: async (k) => objects.get(k) ?? null,
        getText: async (k) => {
          const v = objects.get(k);
          return v !== undefined ? new TextDecoder().decode(v) : null;
        },
        put: async (k, d) => {
          objects.set(k, typeof d === "string" ? encodeUtf8(d) : d);
        },
        del: async (k) => {
          objects.delete(k);
        },
        listKeys: async (p) => [...objects.keys()].filter((k) => k.startsWith(p)),
      },
    });
    const scope = "k7m2p9x1abcdefgh123456";
    const meta = {
      scope,
      command: "orders",
      canonical_filters: { tier: "vip" },
      authz_identity: "staff",
      schema_hash: "sh-1",
      known_fields: {},
    };
    await store.putScopeMeta(PROTOCOL_VERSION, scope, meta);
    expect((await store.getScopeMeta(PROTOCOL_VERSION, scope.slice(0, 8)))?.command).toBe("orders");
    expect(await store.getScopeMeta(PROTOCOL_VERSION, "zz9")).toBeNull();

    let failures = 0;
    const failing = createS3Store({ bucket: "b", endpoint: "http://127.0.0.1:1" });
    const opFns: (() => Promise<unknown>)[] = [
      () => failing.getBaseline(PROTOCOL_VERSION, scope, "m3b8x2v9abcdefgh12345w"),
      () => failing.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: "m3b8x2v9abcdefgh12345w", cas: "v1", entities: [] }),
      () => failing.getScopeMeta(PROTOCOL_VERSION, scope),
      () => failing.putScopeMeta(PROTOCOL_VERSION, scope, meta),
    ];
    for (const run of opFns) {
      let threw = false;
      try {
        await run();
      } catch {
        threw = true;
      }
      expect(threw).toBe(true);
      failures += threw ? 1 : 0;
    }
    expect(failures).toBe(4);
  });
});
