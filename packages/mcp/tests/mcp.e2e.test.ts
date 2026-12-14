import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type EntityRecord, type JsonObject, PROTOCOL_VERSION, type StoreBundle } from "@dyffr/contracts";
import { createShopApp } from "../../../examples/shop/src/shop.wire";
import { assertOracleParity, withEnv, withTempDir } from "../../../scripts/test-invariants";
import { bindEntityPolicy } from "../../codec/src/index";
import { dyffr } from "../../sdk/src/index";
import { createMemoryStore } from "../../store/src/index";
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

  test("[MCP-007] [MERKLE-004] [WAL-004] [WAL-005] [VSIG-012] replica linearizability, --have, op_id arg-mismatch, and cross-principal bare-token isolation", async () => {
    await withTempDir(async (dir) => {
      await withEnv({ DYFFR_QA_DB: join(dir, "qa-db") }, async () => {
        const storeOpts = { cacheDir: join(dir, "cache"), stateDir: join(dir, "state") };
        const handleA = await serveMcp(createShopApp(storeOpts), { transport: "http", port: 0 });
        const handleB = await serveMcp(createShopApp(storeOpts), { transport: "http", port: 0 });
        if (handleA === undefined || handleB === undefined) throw new TypeError("failed to start MCP HTTP handles");
        const callAs = async (
          url: string,
          name: string,
          args: Record<string, unknown>,
          headers: Record<string, string> = {},
        ): Promise<McpCallResult> => {
          const res = await fetch(url, {
            method: "POST",
            headers: { "content-type": "application/json", ...headers },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
          });
          return ((await res.json()) as { readonly result: McpCallResult }).result;
        };
        try {
          const readA0 = await callAs(handleA.url, "orders", { _sync: { budget: 10000 } });
          const tokA0 = (readA0.content[0]?.text.split("\n")[0] ?? "").slice(1);
          const steadyHeal = await callAs(handleA.url, "orders", { _sync: { since: tokA0, have: "dead0000:0" } });
          expect(steadyHeal.isError).toBe(false);
          expect(steadyHeal.content[0]?.text).toContain("+ ord-001");

          const mutB = await callAs(handleB.url, "updateOrder", {
            id: "ord-004",
            status: "shipped",
            _sync: { op_id: "op-desync-b" },
          });
          expect(mutB.isError).toBe(false);

          const readAAfter = await callAs(handleA.url, "orders", { _sync: { budget: 10000 } });
          expect(readAAfter.content[0]?.text).toMatch(/ord-004.*status="shipped"/);

          const staleA = await callAs(handleA.url, "updateOrder", {
            id: "ord-002",
            status: "packed",
            _sync: { if_state: tokA0, op_id: "op-desync-stale-a" },
          });
          expect(staleA.isError).toBe(true);
          expect(staleA._meta?.outcome).toBe("CONFLICT");

          const op1 = await callAs(handleA.url, "updateOrder", {
            id: "spam-07",
            status: "packed",
            _sync: { op_id: "op-mcp-fp-1" },
          });
          expect(op1.isError).toBe(false);
          const opMismatch = await callAs(handleA.url, "updateOrder", {
            id: "spam-08",
            status: "canceled",
            _sync: { op_id: "op-mcp-fp-1" },
          });
          expect(opMismatch.isError).toBe(true);
          expect(opMismatch.content[0]?.text).toContain("OP_ID_CONFLICT");

          const p1Read = await callAs(
            handleA.url,
            "orders",
            { _sync: { fields: ["id", "status"] } },
            { "x-staff-id": "staff-temp-1", "x-warehouse-role": "fulfillment" },
          );
          const p1Tok = (p1Read.content[0]?.text.split("\n")[0] ?? "").slice(1);
          const p1Bare = p1Tok.includes("/") ? p1Tok.slice(p1Tok.indexOf("/") + 1) : p1Tok;
          const p2BareMut = await callAs(
            handleA.url,
            "updateOrder",
            { id: "ord-003", status: "shipped", _sync: { if_state: p1Bare, op_id: "op-xp-bare" } },
            { "x-staff-id": "staff-temp-2", "x-warehouse-role": "manager" },
          );
          expect(p2BareMut.isError).toBe(true);
          expect(p2BareMut._meta?.outcome).toBe("CONFLICT");
        } finally {
          await handleA.stop();
          await handleB.stop();
        }
      });
    });
  });

  test("[MCP-005] serveMcp HTTP returns JSON-RPC ERROR (never HTTP 500 HTML) when driver fetch or store adapter throws", async () => {
    const Policy = bindEntityPolicy<EntityRecord>("Item", { key: "id" }, ["id", "status"]);
    const emptyFilters = { type: "object" as const, properties: {}, decode: (v: JsonObject) => ({ value: v }) };
    const badStore: StoreBundle = {
      ...createMemoryStore(),
      baselines: {
        getBaseline: async () => {
          throw new Error("redis down");
        },
        putBaseline: async () => {
          throw new Error("s3 down");
        },
        getScopeMeta: async () => {
          throw new Error("redis down");
        },
        putScopeMeta: async () => {
          throw new Error("s3 down");
        },
      },
    };
    const fetchThrowApp = dyffr
      .app({ name: "err-http-fetch", version: PROTOCOL_VERSION, store: createMemoryStore() })
      .authz(async () => ({ principal: "p", scope: "s" }))
      .entity(Policy)
      .query("items", {
        filters: emptyFilters,
        fetch: async () => {
          throw new Error("backend list failed: 503");
        },
      });
    const storeThrowApp = dyffr
      .app({ name: "err-http-store", version: PROTOCOL_VERSION, store: badStore })
      .authz(async () => ({ principal: "p", scope: "s" }))
      .entity(Policy)
      .query("items", {
        filters: emptyFilters,
        fetch: async () => ({ entities: [{ id: "i-1", status: "open" }], cas: "v1" }),
      });

    for (const app of [fetchThrowApp, storeThrowApp] as const) {
      const handle = await serveMcp(app, { transport: "http", port: 0 });
      if (handle === undefined) throw new TypeError("failed to start MCP HTTP handle");
      try {
        const res = await fetch(handle.url, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "items", arguments: {} } }),
        });
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toContain("application/json");
        const wire = (await res.json()) as { result?: McpCallResult };
        expect(wire.result?.isError).toBe(true);
        expect(wire.result?._meta?.outcome).toBe("ERROR");
      } finally {
        await handle.stop();
      }
    }
  });

  test("[MCP-013] pre-flight ViewSig guard CONFLICT over MCP does not return a raw JSON error payload in content", async () => {
    await withTempDir(async (dir) => {
      const handle = await serveMcp(createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") }), {
        transport: "http",
        port: 0,
      });
      if (handle === undefined) throw new TypeError("failed to start MCP HTTP handle");
      try {
        const read = await callMcpTool(handle.url, "orders", { _sync: { budget: 100 } });
        const tok = (read.content[0]?.text.split("\n")[0] ?? "").slice(1);
        const hidden = await callMcpTool(handle.url, "updateOrder", {
          id: "ord-003",
          status: "packed",
          _sync: { if_state: tok, op_id: "op-guard-e2e" },
        });
        expect(hidden.isError).toBe(true);
        expect(hidden._meta?.outcome).toBe("CONFLICT");
        expect((hidden.content[0]?.text ?? "").trimStart().startsWith("{")).toBe(false);
      } finally {
        await handle.stop();
      }
    });
  });
});
