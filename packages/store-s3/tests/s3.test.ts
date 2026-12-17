import { describe, expect, test } from "bun:test";
import { PROTOCOL_VERSION, encodeUtf8, isJsonArray, isJsonObject } from "@dyffr/contracts";
import { runBaselineStoreContract } from "../../../scripts/store-contract";
import { expectRejection, loadCoreVectors } from "../../../scripts/test-helpers";
import { buildS3ObjectKey, createS3Store } from "../src/index";

function startS3Emulator(): { url: string; stop: () => void } {
  const objects = new Map<string, Uint8Array>();
  const server = Bun.serve({
    port: 0,
    async fetch(req) {
      const url = new URL(req.url);
      const segments = url.pathname.slice(1).split("/");
      const bucket = segments[0] ?? "";
      const key = segments.slice(1).join("/");
      if (url.searchParams.has("list-type")) {
        const prefix = url.searchParams.get("prefix") ?? "";
        const keys = [...objects.keys()].filter((k) => k.startsWith(`${bucket}/${prefix}`)).map((k) => k.slice(bucket.length + 1));
        return new Response(
          `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>false</IsTruncated>${keys.map((k) => `<Contents><Key>${k}</Key></Contents>`).join("")}</ListBucketResult>`,
          {
            headers: { "content-type": "application/xml" },
          },
        );
      }
      if (req.method === "PUT") {
        objects.set(`${bucket}/${key}`, new Uint8Array(await req.arrayBuffer()));
        return new Response(null, { status: 200 });
      }
      if (req.method === "DELETE") {
        objects.delete(`${bucket}/${key}`);
        return new Response(null, { status: 204 });
      }
      const value = objects.get(`${bucket}/${key}`);
      return value === undefined ? new Response(null, { status: 404 }) : new Response(new Blob([new Uint8Array(value)]));
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, stop: () => server.stop() };
}

runBaselineStoreContract("S3 mock", async () => {
  const objects = new Map<string, Uint8Array>();
  const baselines = createS3Store({
    bucket: "test",
    prefix: "dyffr",
    client: {
      getBytes: async (k) => objects.get(k) ?? null,
      getText: async (k) => {
        const v = objects.get(k);
        return v === undefined ? null : new TextDecoder().decode(v);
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
  return {
    baselines,
    corruptBaseline: async (scope, state) => {
      objects.set(buildS3ObjectKey("dyffr", PROTOCOL_VERSION, scope, `${state}.bin`), new Uint8Array([0, 1, 2, 3]));
    },
  };
});

runBaselineStoreContract("S3 HTTP wire", async () => {
  const server = startS3Emulator();
  return {
    baselines: createS3Store({ bucket: "test-bucket", endpoint: server.url, prefix: "dyffr" }),
    cleanup: async () => server.stop(),
  };
});

describe("@dyffr/store-s3", () => {
  test("[DIST-002] matches core-v1 S3 object key vectors and fails fast on unreachable endpoints", async () => {
    const scope = "k7m2p9x1abcdefgh123456";
    const state = "m3b8x2v9abcdefgh12345w";
    expect(buildS3ObjectKey("dyffr", PROTOCOL_VERSION, scope, `${state}.bin`)).toBe(`dyffr/states/1/${scope}/${state}.bin`);

    const vec = loadCoreVectors();
    const storeKeyVec = vec["storeKeys"];
    const s3Keys = storeKeyVec !== undefined && isJsonObject(storeKeyVec) ? storeKeyVec["s3"] : undefined;
    if (s3Keys === undefined || !isJsonArray(s3Keys)) throw new TypeError("missing s3 key vectors");
    for (const item of s3Keys) {
      if (!isJsonObject(item)) continue;
      const { prefix, ver, scope: sc, file, expected } = item;
      if (typeof prefix === "string" && ver === 1 && typeof sc === "string" && typeof file === "string" && typeof expected === "string") {
        expect(buildS3ObjectKey(prefix, ver, sc, file)).toBe(expected);
      }
    }

    const failing = createS3Store({ bucket: "b", endpoint: "http://127.0.0.1:1" });
    const meta = { scope, command: "orders", canonical_filters: {}, authz_identity: "staff", schema_hash: "sh-1", known_fields: {} };
    for (const run of [
      () => failing.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: state, cas: "v1", entities: [] }),
      () => failing.getScopeMeta(PROTOCOL_VERSION, scope),
      () => failing.putScopeMeta(PROTOCOL_VERSION, scope, meta),
    ]) {
      await expectRejection(run);
    }
  });
});
