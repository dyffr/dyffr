import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { type EntityRecord, PROTOCOL_VERSION } from "@dyffr/contracts";
import { createShopApp } from "../../../examples/shop/src/shop.wire";
import { EmptyFilterSchema, makeThrowingStore } from "../../../scripts/test-helpers";
import { assertOracleParity, withEnv, withTempDir } from "../../../scripts/test-invariants";
import { bindEntityPolicy } from "../../codec/src/index";
import { dyffr } from "../../sdk/src/index";
import { createMemoryStore } from "../../store/src/index";
import { createMcpClientProxy, serveMcp } from "../src/index";
import { callMcpTool, postJsonRpc } from "./fixtures";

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
        try {
          const readA0 = await callMcpTool(handleA.url, "orders", { _sync: { budget: 10000 } });
          const tokA0 = (readA0.content[0]?.text.split("\n")[0] ?? "").slice(1);
          const steadyHeal = await callMcpTool(handleA.url, "orders", { _sync: { since: tokA0, have: "dead0000:0" } });
          expect(steadyHeal.isError).toBe(false);
          expect(steadyHeal.content[0]?.text).toContain("+ ord-001");

          const mutB = await callMcpTool(handleB.url, "updateOrder", {
            id: "ord-004",
            status: "shipped",
            _sync: { op_id: "op-desync-b" },
          });
          expect(mutB.isError).toBe(false);

          const readAAfter = await callMcpTool(handleA.url, "orders", { _sync: { budget: 10000 } });
          const readAAfter2 = await callMcpTool(handleA.url, "orders", { _sync: { budget: 10000 } });
          const mutCas = (mutB.content[0]?.text.split("\n")[0] ?? "").split(":")[1]?.split("~")[0];
          const readACas = (readAAfter.content[0]?.text.split("\n")[0] ?? "").split(":")[1]?.split("~")[0];
          expect(readACas).toBe(mutCas);
          expect(readAAfter2.content[0]?.text).toBe(readAAfter.content[0]?.text);
          expect(readAAfter.content[0]?.text).toMatch(/ord-004.*status="shipped"/);

          const staleA = await callMcpTool(handleA.url, "updateOrder", {
            id: "ord-002",
            status: "packed",
            _sync: { if_state: tokA0, op_id: "op-desync-stale-a" },
          });
          expect(staleA.isError).toBe(true);
          expect(staleA._meta?.outcome).toBe("CONFLICT");

          const op1 = await callMcpTool(handleA.url, "updateOrder", { id: "spam-07", status: "packed", _sync: { op_id: "op-mcp-fp-1" } });
          expect(op1.isError).toBe(false);
          const opMismatch = await callMcpTool(handleA.url, "updateOrder", {
            id: "spam-08",
            status: "canceled",
            _sync: { op_id: "op-mcp-fp-1" },
          });
          expect(opMismatch.isError).toBe(true);
          expect(opMismatch.content[0]?.text).toContain("OP_ID_CONFLICT");

          const p1Read = await callMcpTool(
            handleA.url,
            "orders",
            { _sync: { fields: ["id", "status"] } },
            { "x-staff-id": "staff-temp-1", "x-warehouse-role": "fulfillment" },
          );
          const p1Tok = (p1Read.content[0]?.text.split("\n")[0] ?? "").slice(1);
          const p1Bare = p1Tok.includes("/") ? p1Tok.slice(p1Tok.indexOf("/") + 1) : p1Tok;
          const p2BareMut = await callMcpTool(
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
    const fetchThrowApp = dyffr
      .app({ name: "err-http-fetch", version: PROTOCOL_VERSION, store: createMemoryStore() })
      .authz(async () => ({ principal: "p", scope: "s" }))
      .entity(Policy)
      .query("items", {
        filters: EmptyFilterSchema,
        fetch: async () => {
          throw new Error("backend list failed: 503");
        },
      });
    const storeThrowApp = dyffr
      .app({ name: "err-http-store", version: PROTOCOL_VERSION, store: makeThrowingStore() })
      .authz(async () => ({ principal: "p", scope: "s" }))
      .entity(Policy)
      .query("items", { filters: EmptyFilterSchema, fetch: async () => ({ entities: [{ id: "i-1", status: "open" }], cas: "v1" }) });

    for (const app of [fetchThrowApp, storeThrowApp] as const) {
      const handle = await serveMcp(app, { transport: "http", port: 0 });
      if (handle === undefined) throw new TypeError("failed to start MCP HTTP handle");
      try {
        const { status, headers, raw } = await postJsonRpc(
          handle.url,
          JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "items", arguments: {} } }),
          { accept: "application/json" },
        );
        expect(status === 200 && (headers.get("content-type") ?? "").includes("application/json")).toBe(true);
        const wire = JSON.parse(raw) as { result?: { isError?: boolean; _meta?: { outcome?: string } } };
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
        const hiddenText = hidden.content[0]?.text ?? "";
        expect(hiddenText === "" || hiddenText.startsWith("@")).toBe(true);

        const maskedRead = await callMcpTool(handle.url, "orders", { _sync: { fields: ["customer", "tier"] } });
        const maskedTok = (maskedRead.content[0]?.text.split("\n")[0] ?? "").slice(1);
        const maskedWrite = await callMcpTool(handle.url, "updateOrder", {
          id: "ord-001",
          status: "packed",
          _sync: { if_state: maskedTok, op_id: "op-guard-mask" },
        });
        expect(maskedWrite.isError && maskedWrite._meta?.outcome === "CONFLICT").toBe(true);
        const maskedText = maskedWrite.content[0]?.text ?? "";
        expect(maskedText === "" || maskedText.startsWith("@")).toBe(true);

        const scopedWrite = await callMcpTool(
          handle.url,
          "updateOrder",
          { id: "ord-001", status: "packed", _sync: { if_state: maskedTok, op_id: "op-guard-scope" } },
          { "x-staff-id": "other-staff", "x-warehouse-role": "audit" },
        );
        expect(scopedWrite.isError && scopedWrite._meta?.outcome === "CONFLICT").toBe(true);
        const scopedText = scopedWrite.content[0]?.text ?? "";
        expect(scopedText === "" || scopedText.startsWith("@")).toBe(true);
      } finally {
        await handle.stop();
      }
    });
  });

  test("[MCP-008] [MCP-009] [MCP-012] [E2E-SHOP-003] validates _sync types, proto keys, SSE error diagnostics, and multi-entity OCC divergence over HTTP", async () => {
    await withTempDir(async (dir) => {
      const handle = await serveMcp(createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") }), {
        transport: "http",
        port: 0,
      });
      if (handle === undefined) throw new TypeError("failed to start MCP HTTP handle");
      try {
        for (const badPlan of ["true", "yes", 1] as const) {
          const bad = await callMcpTool(handle.url, "updateOrder", { id: "ord-001", status: "canceled", _sync: { plan: badPlan } });
          expect(bad.isError && (bad.content[0]?.text ?? "").includes("INVALID_SYNC_ARG")).toBe(true);
        }
        const badTimeout = await callMcpTool(handle.url, "updateOrder", {
          id: "ord-001",
          _sync: { until: "etaMin <= 0", timeout: 2.5 },
        });
        expect(badTimeout.isError && (badTimeout.content[0]?.text ?? "").includes("INVALID_SYNC_ARG")).toBe(true);
        const verifyPending = await callMcpTool(handle.url, "orders", { _sync: { fields: ["status"], budget: 30 } });
        expect(verifyPending.content[0]?.text).toContain('ord-001 status="pending"');

        for (const body of [
          '{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"orders","arguments":{"_sync":{"__proto__":{"polluted":true}}}}}',
          '{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"orders","arguments":{"__proto__":{"polluted":true}}}}',
        ] as const) {
          const { raw } = await postJsonRpc(handle.url, body);
          const wire = JSON.parse(raw) as { id?: number | null; error?: { code?: number }; result?: { isError?: boolean } };
          expect(wire.id).toBe(9);
          expect(wire.error).toBe(undefined);
          expect(wire.result?.isError).toBe(true);
        }

        const sseErr = await fetch(handle.url, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "text/event-stream" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 15, method: "tools/call", params: { name: "nosuchtool", arguments: {} } }),
        });
        const sseText = await sseErr.text();
        expect(sseText.includes("notifications/message") && sseText.includes("UNKNOWN_COMMAND")).toBe(true);

        const baseTok = (
          (await callMcpTool(handle.url, "orders", { _sync: { format: "compact" } })).content[0]?.text.split("\n")[0] ?? ""
        ).slice(1);
        await callMcpTool(handle.url, "updateOrder", { id: "ord-002", status: "packed", _sync: { op_id: "mcp-multi-1" } });
        await callMcpTool(handle.url, "updateOrder", { id: "ord-003", status: "packed", _sync: { op_id: "mcp-multi-2" } });
        const clash = await callMcpTool(handle.url, "updateOrder", {
          id: "ord-001",
          status: "shipped",
          _sync: { if_state: baseTok, op_id: "mcp-multi-3" },
        });
        expect(clash.isError && clash._meta?.outcome === "CONFLICT").toBe(true);
        const clashText = clash.content[0]?.text ?? "";
        expect(
          clashText.includes("~ ord-002 /status:") && clashText.includes("~ ord-003 /status:") && !clashText.includes("+ ord-001"),
        ).toBe(true);
      } finally {
        await handle.stop();
      }
    });
  });
});
