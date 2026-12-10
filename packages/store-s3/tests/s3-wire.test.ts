import { describe, expect, test } from "bun:test";
import { PROTOCOL_VERSION } from "@dyffr/contracts";
import { createS3Store } from "../src/index";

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
        const body = `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>false</IsTruncated>${keys.map((k) => `<Contents><Key>${k}</Key></Contents>`).join("")}</ListBucketResult>`;
        return new Response(body, { headers: { "content-type": "application/xml" } });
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
      if (value === undefined) return new Response(null, { status: 404 });
      return new Response(new Blob([new Uint8Array(value)]));
    },
  });
  return { url: `http://127.0.0.1:${server.port}`, stop: () => server.stop() };
}

describe("@dyffr/store-s3 default wire adapter", () => {
  test("[DIST-002] drives baselines and scope metadata against a live S3 endpoint", async () => {
    const server = startS3Emulator();
    try {
      const store = createS3Store({ bucket: "test-bucket", endpoint: server.url, prefix: "dyffr" });
      const scope = "k7m2p9x1abcdefgh123456";
      const state = "m3b8x2v9abcdefgh12345w";
      await store.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: state, cas: "v1", entities: [{ id: "1" }] });
      expect((await store.getBaseline(PROTOCOL_VERSION, scope, state))?.entities.map((e) => e["id"])).toStrictEqual(["1"]);
      expect((await store.getBaseline(PROTOCOL_VERSION, scope.slice(0, 8), state.slice(0, 8)))?.cas).toBe("v1");
      expect(await store.getBaseline(PROTOCOL_VERSION, "ghostscopecount9", state)).toBeNull();
      const meta = {
        scope,
        command: "orders",
        canonical_filters: { tier: "vip" },
        authz_identity: "staff",
        schema_hash: "sh-1",
        known_fields: {},
      };
      await store.putScopeMeta(PROTOCOL_VERSION, scope, meta);
      expect((await store.getScopeMeta(PROTOCOL_VERSION, scope))?.command).toBe("orders");
      expect((await store.getScopeMeta(PROTOCOL_VERSION, scope.slice(0, 8)))?.schema_hash).toBe("sh-1");
      expect(await store.getScopeMeta(PROTOCOL_VERSION, "zz9")).toBeNull();
    } finally {
      server.stop();
    }
  });
});
