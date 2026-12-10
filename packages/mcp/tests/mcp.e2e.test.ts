import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createShopApp } from "../../../examples/shop/src/shop.wire";
import { withTempDir } from "../../../scripts/test-invariants";
import { createMcpClientProxy, serveMcp } from "../src/index";

describe("@dyffr/mcp", () => {
  test("HTTP JSON-RPC + clientProxy ViewSig preservation", async () => {
    await withTempDir(async (dir) => {
      const shopApp = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
      const handle = await serveMcp(shopApp, { transport: "http", port: 0 });
      expect(handle?.port ?? 0).toBeGreaterThan(0);
      if (handle === undefined) return;
      try {
        const proxy = createMcpClientProxy({
          callTool: async (name, args) => {
            const res = await fetch(handle.url, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
            });
            const body = (await res.json()) as { readonly result: Awaited<ReturnType<typeof proxy.call>> };
            return body.result;
          },
        });
        const r1 = await proxy.call("orders", {}, { fields: ["status"], budget: 75 });
        expect(r1.isError).toBe(false);
      } finally {
        await handle.stop();
      }
    });
  });
});
