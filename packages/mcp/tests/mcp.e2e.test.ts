import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createShopApp } from "../../../examples/shop/src/shop.wire";
import { withTempDir } from "../../../scripts/test-invariants";
import { createMcpClientProxy, serveMcp } from "../src/index";

describe("@dyffr/mcp", () => {
  test("HTTP notifications, multi-turn Merkle clientProxy parity, mutation isolation, and stateless failover conflict", async () => {
    await withTempDir(async (dir) => {
      const storeOpts = { cacheDir: join(dir, "cache"), stateDir: join(dir, "state") };
      const appA = createShopApp(storeOpts);
      const appB = createShopApp(storeOpts);
      const handleA = await serveMcp(appA, { transport: "http", port: 0 });
      const handleB = await serveMcp(appB, { transport: "http", port: 0 });
      if (handleA === undefined || handleB === undefined) return;
      try {
        const notifRes = await fetch(handleA.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
        });
        expect(notifRes.status).toBe(202);

        const callOn = async (url: string, name: string, args: Record<string, unknown>) => {
          const res = await fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
          });
          return ((await res.json()) as { readonly result: Awaited<ReturnType<typeof proxy.call>> }).result;
        };

        const proxy = createMcpClientProxy({
          mutateTools: ["updateOrder"],
          callTool: (name, args) => callOn(handleA.url, name, args),
        });
        const r1 = await proxy.call("orders", {}, { fields: ["status", "ship", "items"], budget: 75 });
        expect(r1.isError).toBe(false);
        const r2 = await proxy.call("orders", {}, { fields: ["status", "ship", "items"], budget: 75 });
        expect(r2.isError).toBe(false);
        expect(r2.content[0]?.text).toBe("=");

        const tok = (r1.content[0]?.text.split("\n")[0] ?? "").slice(1);
        const mutOk = await proxy.call("updateOrder", { id: "ord-001", status: "packed" }, { ifState: tok, opId: "op-a" });
        expect(mutOk.isError).toBe(false);
        const conflictB = await callOn(handleB.url, "updateOrder", {
          id: "ord-003",
          status: "canceled",
          _sync: { if_state: tok, op_id: "op-b" },
        });
        expect(conflictB.isError).toBe(true);
        expect(conflictB._meta?.outcome).toBe("CONFLICT");
      } finally {
        await handleA.stop();
        await handleB.stop();
      }
    });
  });
});
