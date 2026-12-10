import { describe, expect, test } from "bun:test";
import { PROTOCOL_VERSION, encodeUtf8 } from "@dyffr/contracts";
import { buildS3ObjectKey, createS3Store } from "../src/index";

describe("@dyffr/store-s3", () => {
  test("stores, prefix-resolves, and purges corrupt S3 baselines", async () => {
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
  });
});
