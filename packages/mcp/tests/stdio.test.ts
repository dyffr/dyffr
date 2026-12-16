import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { TransportApp } from "@dyffr/contracts";
import { createShopApp } from "../../../examples/shop/src/shop.wire";
import { withTempDir } from "../../../scripts/test-invariants";
import {
  type McpHttpOptions,
  type McpHttpServerHandle,
  type McpStdioOptions,
  createMcpClientProxy,
  serveMcp,
  serveMcpHttp,
  serveMcpStdio,
} from "../src/index";
import { serveMcpCore } from "../src/mcp.core";
import { callMcpTool, spawnShopStdio } from "./fixtures";

async function withStdinFeed(requests: readonly string[], run: () => Promise<void>): Promise<string[]> {
  const outChunks: string[] = [];
  const origOut = process.stdout.write;
  const bunGlobal = Bun as Record<string, unknown>;
  const origStdin = bunGlobal["stdin"];
  const encoder = new TextEncoder();
  bunGlobal["stdin"] = {
    stream: () =>
      new ReadableStream<Uint8Array>({
        start: (controller) => {
          for (const line of requests) controller.enqueue(encoder.encode(`${line}\n`));
          controller.close();
        },
      }),
  };
  process.stdout.write = ((chunk: string) => {
    outChunks.push(String(chunk));
    return true;
  }) as typeof process.stdout.write;
  try {
    await run();
  } finally {
    process.stdout.write = origOut;
    bunGlobal["stdin"] = origStdin;
  }
  return outChunks;
}

describe("@dyffr/mcp stdio transport", () => {
  test("routes stdio and http serve modes cleanly and runs in-process stdin adapter", async () => {
    const calls: string[] = [];
    const handle: McpHttpServerHandle = {
      url: "http://127.0.0.1:9/mcp",
      port: 9,
      stop: async () => {
        calls.push("stopped");
      },
    };
    let httpOpts: McpHttpOptions | undefined;
    let stdioOpts: McpStdioOptions | undefined;
    const app = createShopApp();
    const deps = {
      serveStdio: async (target: TransportApp, opts?: McpStdioOptions) => {
        calls.push(`stdio:${target.name}`);
        stdioOpts = opts;
      },
      serveHttp: async (target: TransportApp, opts?: McpHttpOptions) => {
        calls.push(`http:${target.name}`);
        httpOpts = opts;
        return handle;
      },
    };
    expect(await serveMcpCore(app, { transport: "http", port: 7777, hostname: "0.0.0.0", path: "/mcp" }, deps)).toBe(handle);
    expect(httpOpts).toStrictEqual({ port: 7777, hostname: "0.0.0.0", path: "/mcp" });
    expect(await serveMcpCore(app, { transport: "stdio", authHeader: "Bearer t", headers: { "x-a": "1" } }, deps)).toBe(undefined);
    expect(stdioOpts).toStrictEqual({ authHeader: "Bearer t", headers: { "x-a": "1" } });
    expect(await serveMcpCore(app, undefined, deps)).toBe(undefined);
    const viaPort = await serveMcpCore(app, { port: 4321 }, deps);
    expect(httpOpts).toStrictEqual({ port: 4321, hostname: undefined, path: undefined });
    expect(calls).toStrictEqual(["http:shop", "stdio:shop", "stdio:shop", "http:shop"]);
    await (viaPort ?? handle).stop();
    expect(calls.at(-1)).toBe("stopped");

    const requests = [
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      "glarb!",
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "orders", arguments: { _sync: { budget: 10 } } } }),
    ];
    const lines = (await withStdinFeed(requests, () => serveMcpStdio(createShopApp(), {}))).join("").trim().split("\n");
    const parsed = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(parsed[0]).toStrictEqual({ jsonrpc: "2.0", id: 1, result: {} });
    expect((parsed[1]?.["error"] as { code?: number } | undefined)?.["code"]).toBe(-32700);
    const callRes = parsed[2]?.["result"] as { isError?: boolean; content?: { text?: string }[] } | undefined;
    expect(callRes?.isError === false && (callRes?.content?.[0]?.text ?? "").startsWith("@")).toBe(true);

    const direct = await withStdinFeed([JSON.stringify({ jsonrpc: "2.0", id: 3, method: "ping" })], async () => {
      expect(await serveMcp(createShopApp(), { transport: "stdio" })).toBe(undefined);
    });
    expect(direct.join("")).toContain('"id":3');
  });

  test("[MCP-001] answers initialize, tools/list, tools/call, and rejects unknown methods over stdio", async () => {
    const io = spawnShopStdio();
    try {
      io.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
      io.send({ jsonrpc: "2.0", method: "notifications/initialized" });
      io.writeRaw("not-json-at-all");
      io.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      io.send({ jsonrpc: "2.0", id: 3, method: "bogus/method" });
      io.send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "orders", arguments: { _sync: { budget: 20 } } } });
      io.send({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "orders", arguments: { _sync: { bogus_key: 1 } } } });
      const lines = await io.readUntil((c) => c.some((l) => l.includes('"id":5')));
      const parsed = lines.map(
        (l) =>
          JSON.parse(l) as {
            id?: number | null;
            method?: string;
            error?: { code?: number };
            result?: { isError?: boolean; content?: { text?: string }[]; tools?: unknown[] };
          },
      );
      const byId = (id: number) => parsed.find((m) => m.id === id);
      expect(byId(1)?.result !== undefined).toBe(true);
      expect(parsed[1]?.id === null && parsed[1]?.error?.code === -32700).toBe(true);
      expect(byId(2)?.result?.tools?.length ?? 0).toBeGreaterThan(0);
      expect(byId(3)?.error?.code).toBe(-32601);
      expect(byId(4)?.result?.isError === false && byId(4)?.result?.content?.[0]?.text?.startsWith("@")).toBe(true);
      expect(byId(5)?.result?.isError).toBe(true);
    } finally {
      await io.close();
    }
  });

  test("serves HTTP, SSE, and proxy calls cleanly", async () => {
    const handle = await serveMcpHttp(createShopApp(), { port: 0 });
    try {
      const direct = await callMcpTool(handle.url, "orders", { _sync: { budget: 20 } });
      expect(direct.isError === false && (direct.content[0]?.text ?? "").startsWith("@")).toBe(true);

      const sseRes = await fetch(handle.url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 7,
          method: "tools/call",
          params: { name: "orders", arguments: { _sync: { budget: 20 } } },
        }),
      });
      expect(sseRes.status).toBe(200);
      const sseBody = await sseRes.text();
      expect(sseBody.includes("data:") && sseBody.includes('"isError":false')).toBe(true);

      const proxy = createMcpClientProxy({
        mutateTools: [],
        callTool: (name, args) => callMcpTool(handle.url, name, args),
      });
      const r = await proxy.call("orders", {}, { fields: ["status"], budget: 30 });
      expect(r.isError === false && (r.content[0]?.text ?? "").startsWith("@")).toBe(true);
    } finally {
      await handle.stop();
    }
  });

  test("[MCP-006] gate polling emits notifications/progress on both stdio and HTTP SSE", async () => {
    await withTempDir(async (dir) => {
      const storeOpts = { cacheDir: join(dir, "cache"), stateDir: join(dir, "state") };
      const io = spawnShopStdio(storeOpts);
      try {
        io.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
        io.send({ jsonrpc: "2.0", method: "notifications/initialized" });
        io.send({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: {
            name: "updateOrder",
            arguments: { id: "ord-002", status: "shipped", _sync: { until: "etaMin <= 0", timeout: "1s", op_id: "hb-stdio" } },
            _meta: { progressToken: "qa-hb-1" },
          },
        });
        const lines = await io.readUntil((c) => c.some((l) => l.includes('"id":2')), 8000);
        expect(lines.some((l) => l.includes("notifications/progress") && l.includes("qa-hb-1"))).toBe(true);
      } finally {
        await io.close();
      }

      const handle = await serveMcpHttp(createShopApp(storeOpts), { port: 0 });
      try {
        const res = await fetch(handle.url, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "text/event-stream" },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: {
              name: "updateOrder",
              arguments: { id: "ord-002", status: "shipped", _sync: { until: "etaMin <= 0", timeout: "1s", op_id: "hb-http" } },
              _meta: { progressToken: "qa-hb-2" },
            },
          }),
        });
        const sse = await res.text();
        expect(sse.includes("notifications/progress") && sse.includes("qa-hb-2") && sse.includes("GATE_TIMEOUT")).toBe(true);
      } finally {
        await handle.stop();
      }
    });
  });

  test("[MCP-009] [MCP-010] [MCP-011] [MCP-012] stdio enforces diagnostics, id types, >53-bit ids, and __proto__ keys", async () => {
    await withTempDir(async (dir) => {
      const io = spawnShopStdio({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
      try {
        io.writeRaw('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}');
        io.writeRaw('{"jsonrpc":"2.0","method":"notifications/initialized"}');
        io.writeRaw('{"jsonrpc":"2.0","id":123456789012345678901234567890,"method":"tools/list"}');
        io.writeRaw('{"jsonrpc":"2.0","id":{"x":1},"method":"tools/list"}');
        io.writeRaw('{"jsonrpc":"2.0","id":[1],"method":"tools/list"}');
        io.writeRaw('{"jsonrpc":"2.0","id":true,"method":"tools/list"}');
        io.writeRaw('{"jsonrpc":"2.0","id":98,"method":"tools/list","params":"x"}');
        io.writeRaw(
          '{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"orders","arguments":{"_sync":{"__proto__":{"polluted":true}}}}}',
        );
        io.writeRaw(
          '{"jsonrpc":"2.0","id":11,"method":"tools/call","params":{"name":"orders","arguments":{"_sync":{"constructor":{"x":1}}}}}',
        );
        io.writeRaw(
          '{"jsonrpc":"2.0","id":12,"method":"tools/call","params":{"name":"orders","arguments":{"__proto__":{"polluted":true}}}}',
        );
        io.writeRaw('{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"nosuchtool","arguments":{}}}');
        io.writeRaw('{"jsonrpc":"2.0","id":99,"method":"ping"}');
        const stdioLines = await io.readUntil((c) => c.some((l) => l.includes('"id":99')), 8000);
        expect(stdioLines.some((l) => l.includes('"id":123456789012345678901234567890'))).toBe(true);
        const parsedMsgs = stdioLines.map(
          (l) =>
            JSON.parse(l) as { id?: number | boolean | object; method?: string; error?: { code?: number }; result?: { isError?: boolean } },
        );
        for (const badMsg of parsedMsgs.filter((m) => m.id === 98 || m.id === true || (typeof m.id === "object" && m.id !== null))) {
          expect(badMsg.error?.code).toBe(-32600);
        }
        for (const keyTestId of [9, 11, 12] as const) {
          const msg = parsedMsgs.find((m) => m.id === keyTestId);
          expect(msg?.error).toBe(undefined);
          expect(msg?.result?.isError).toBe(true);
        }
        expect(parsedMsgs.some((m) => m.method === "notifications/message")).toBe(true);
      } finally {
        await io.close();
      }
    });
  });
});
