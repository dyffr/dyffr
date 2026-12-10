import { describe, expect, test } from "bun:test";
import type { TransportApp } from "@dyffr/contracts";
import { createShopApp } from "../../../examples/shop/src/shop.wire";
import { serveMcp, serveMcpStdio } from "../src/index";
import { serveMcpCore } from "../src/mcp.core";
import type { McpHttpOptions, McpHttpServerHandle, McpStdioOptions } from "../src/mcp.types";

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

describe("@dyffr/mcp serve modes", () => {
  test("routes stdio and http modes to the matching transport with forwarded options", async () => {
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
    const viaHttp = await serveMcpCore(app, { transport: "http", port: 7777, hostname: "0.0.0.0", path: "/mcp" }, deps);
    expect(viaHttp).toBe(handle);
    expect(httpOpts).toStrictEqual({ port: 7777, hostname: "0.0.0.0", path: "/mcp" });
    const viaStdio = await serveMcpCore(app, { transport: "stdio", authHeader: "Bearer t", headers: { "x-a": "1" } }, deps);
    expect(viaStdio).toBe(undefined);
    expect(stdioOpts).toStrictEqual({ authHeader: "Bearer t", headers: { "x-a": "1" } });
    const defaulted = await serveMcpCore(app, undefined, deps);
    expect(defaulted).toBe(undefined);
    const viaPort = await serveMcpCore(app, { port: 4321 }, deps);
    expect(viaPort).toBe(handle);
    expect(httpOpts).toStrictEqual({ port: 4321, hostname: undefined, path: undefined });
    expect(calls).toStrictEqual(["http:shop", "stdio:shop", "stdio:shop", "http:shop"]);
    const stoppedHandle = viaPort ?? handle;
    await stoppedHandle.stop();
    expect(calls[calls.length - 1]).toBe("stopped");
  });

  test("[MCP-001] serves the stdio jsonrpc loop end to end through an in-process stdin adapter", async () => {
    const requests = [
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      "glarb!",
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "orders", arguments: { _sync: { budget: 10 } } },
      }),
    ];
    const outChunks = await withStdinFeed(requests, async () => {
      await serveMcpStdio(createShopApp(), {});
    });
    const lines = outChunks.join("").trim().split("\n");
    expect(lines.length).toBe(3);
    const parsed = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(parsed[0]).toStrictEqual({ jsonrpc: "2.0", id: 1, result: {} });
    expect(parsed[1]?.["id"]).toBe(null);
    expect((parsed[1]?.["error"] as { code?: number } | undefined)?.["code"]).toBe(-32700);
    expect(parsed[2]?.["id"]).toBe(2);
    const callResult = parsed[2]?.["result"] as { isError?: boolean; content?: { text?: string }[] } | undefined;
    expect(callResult?.isError).toBe(false);
    expect(callResult?.content?.[0]?.text?.startsWith("@")).toBe(true);
  });

  test("wires stdio mode through the shared transport deps when using serveMcp", async () => {
    const outChunks = await withStdinFeed([JSON.stringify({ jsonrpc: "2.0", id: 3, method: "ping" })], async () => {
      const handle = await serveMcp(createShopApp(), { transport: "stdio" });
      expect(handle).toBe(undefined);
    });
    const out = outChunks.join("");
    expect(out).toContain('"id":3');
    expect(out).toContain('"result":{}');
  });
});
