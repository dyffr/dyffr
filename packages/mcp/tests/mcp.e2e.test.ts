import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createShopApp } from "../../../examples/shop/src/shop.wire";
import { assertOracleParity, withTempDir } from "../../../scripts/test-invariants";
import { createMcpClientProxy, serveMcp } from "../src/index";

type McpCallResult = Awaited<ReturnType<ReturnType<typeof createMcpClientProxy>["call"]>>;

async function callMcpTool(url: string, name: string, args: Record<string, unknown>): Promise<McpCallResult> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  return ((await res.json()) as { readonly result: McpCallResult }).result;
}

describe("@dyffr/mcp", () => {
  test("[MCP-002] HTTP notifications, replica oracle parity, --have compaction recovery, and failover conflict", async () => {
    await withTempDir(async (dir) => {
      const storeOpts = { cacheDir: join(dir, "cache"), stateDir: join(dir, "state") };
      const handleA = await serveMcp(createShopApp(storeOpts), { transport: "http", port: 0 });
      const handleB = await serveMcp(createShopApp(storeOpts), { transport: "http", port: 0 });
      if (handleA === undefined || handleB === undefined) throw new TypeError("failed to start MCP HTTP handles");
      try {
        const notifRes = await fetch(handleA.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
        });
        expect(notifRes.status).toBe(202);

        await assertOracleParity(
          [{ fields: ["status", "ship", "items"], budget: 75 }],
          async (sync) => (await callMcpTool(handleA.url, "orders", { _sync: sync })).content[0]?.text ?? "",
          async (sync) => (await callMcpTool(handleB.url, "orders", { _sync: sync })).content[0]?.text ?? "",
        );

        const proxy = createMcpClientProxy({
          mutateTools: ["updateOrder"],
          callTool: (name, args) => callMcpTool(handleA.url, name, args),
        });
        const r1 = await proxy.call("orders", {}, { fields: ["status", "ship", "items"], budget: 75 });
        expect(r1.isError).toBe(false);
        const r2 = await proxy.call("orders", {}, { fields: ["status", "ship", "items"], budget: 75 });
        expect(r2.isError).toBe(false);
        expect(r2.content[0]?.text).toBe("=");

        const tok = (r1.content[0]?.text.split("\n")[0] ?? "").slice(1);
        const healed = await callMcpTool(handleB.url, "orders", { _sync: { since: tok, have: "dead0000:0" } });
        expect(healed.isError).toBe(false);
        expect(healed.content[0]?.text.includes("/")).toBe(true);

        const mutOk = await proxy.call("updateOrder", { id: "ord-001", status: "packed" }, { ifState: tok, opId: "op-a" });
        expect(mutOk.isError).toBe(false);
        const replayB = await callMcpTool(handleB.url, "updateOrder", {
          id: "ord-001",
          status: "packed",
          _sync: { if_state: tok, op_id: "op-a" },
        });
        expect(replayB.isError).toBe(false);
        expect(replayB.content[0]?.text).toBe(mutOk.content[0]?.text);

        const hiddenB = await callMcpTool(handleB.url, "updateOrder", {
          id: "ord-003",
          status: "canceled",
          _sync: { if_state: tok, op_id: "op-b" },
        });
        expect(hiddenB.isError).toBe(true);
        expect(hiddenB._meta?.outcome).toBe("CONFLICT");

        const staleB = await callMcpTool(handleA.url, "updateOrder", {
          id: "ord-001",
          status: "shipped",
          _sync: { if_state: tok, op_id: "op-c" },
        });
        expect(staleB.isError).toBe(true);
        expect(staleB._meta?.outcome).toBe("CONFLICT");
      } finally {
        await handleA.stop();
        await handleB.stop();
      }
    });
  });
});
