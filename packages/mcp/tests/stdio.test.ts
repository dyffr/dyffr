import { describe, expect, test } from "bun:test";
import { createShopApp } from "../../../examples/shop/src/shop.wire";
import { createMcpClientProxy, serveMcpHttp } from "../src/index";
import type { McpToolCallResult } from "../src/index";

async function callTool(
  url: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ result: { isError?: boolean; content?: { text?: string }[] } }> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  return (await res.json()) as { result: { isError?: boolean; content?: { text?: string }[] } };
}

describe("@dyffr/mcp stdio transport", () => {
  test("[MCP-001] answers initialize, tools/list, tools/call, and rejects unknown methods over stdio", async () => {
    const script = `
      import { createShopApp } from "${import.meta.dir}/../../../examples/shop/src/shop.wire";
      import { serveMcpStdio } from "${import.meta.dir}/../src/index";
      await serveMcpStdio(createShopApp(), {});
    `;
    const proc = Bun.spawn(["bun", "-e", script], { stdout: "pipe", stdin: "pipe", stderr: "pipe" });
    const reader = proc.stdout.getReader();
    const send = (msg: object): void => {
      void proc.stdin.write(`${JSON.stringify(msg)}\n`);
      void proc.stdin.flush();
    };
    const readLines = async (count: number, timeoutMs = 15000): Promise<string[]> => {
      const lines: string[] = [];
      const timer = setTimeout(() => proc.kill(), timeoutMs);
      try {
        while (lines.length < count) {
          const chunk = await reader.read();
          if (chunk.done) break;
          for (const line of new TextDecoder().decode(chunk.value).split("\n")) {
            if (line.trim().length > 0) lines.push(line);
          }
        }
      } finally {
        clearTimeout(timer);
      }
      return lines;
    };
    try {
      send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
      send({ jsonrpc: "2.0", method: "notifications/initialized" });
      void proc.stdin.write("not-json-at-all\n");
      void proc.stdin.flush();
      send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
      send({ jsonrpc: "2.0", id: 3, method: "bogus/method" });
      send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "orders", arguments: { _sync: { budget: 20 } } } });
      send({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "orders", arguments: { _sync: { bogus_key: 1 } } } });
      const lines = await readLines(6);
      expect(lines.length).toBe(6);
      const parsed = lines.map(
        (l) =>
          JSON.parse(l) as {
            id?: number | null;
            error?: { code?: number };
            result?: { isError?: boolean; content?: { text?: string }[]; tools?: unknown[] };
          },
      );
      expect(parsed[0]?.id).toBe(1);
      expect(parsed[0]?.result !== undefined).toBe(true);
      expect(parsed[1]?.id).toBe(null);
      expect(parsed[1]?.error?.code).toBe(-32700);
      expect(parsed[2]?.id).toBe(2);
      expect(parsed[2]?.result?.tools?.length ?? 0).toBeGreaterThan(0);
      expect(parsed[3]?.id).toBe(3);
      expect(parsed[3]?.error?.code).toBe(-32601);
      expect(parsed[4]?.id).toBe(4);
      expect(parsed[4]?.result?.isError).toBe(false);
      expect(parsed[4]?.result?.content?.[0]?.text?.startsWith("@")).toBe(true);
      expect(parsed[5]?.id).toBe(5);
      expect(parsed[5]?.result?.isError).toBe(true);
    } finally {
      proc.kill();
      await proc.exited;
    }
  });

  test("keeps http transport working alongside stdio coverage", async () => {
    const handle = await serveMcpHttp(createShopApp(), { port: 0 });
    try {
      const res = await callTool(handle.url, "orders", { _sync: { budget: 20 } });
      expect(res.result.isError).toBe(false);
      expect(res.result.content?.[0]?.text?.startsWith("@")).toBe(true);
    } finally {
      await handle.stop();
    }
  });

  test("streams tool calls over SSE when requested", async () => {
    const handle = await serveMcpHttp(createShopApp(), { port: 0 });
    try {
      const res = await fetch(handle.url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "text/event-stream" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 7,
          method: "tools/call",
          params: { name: "orders", arguments: { _sync: { budget: 20 } } },
        }),
      });
      expect(res.status).toBe(200);
      const body = await res.text();
      expect(body).toContain("data:");
      expect(body).toContain('"isError":false');
    } finally {
      await handle.stop();
    }
  });

  test("proxies tool calls through the client proxy wrapper", async () => {
    const handle = await serveMcpHttp(createShopApp(), { port: 0 });
    try {
      const proxy = createMcpClientProxy({
        mutateTools: [],
        callTool: async (name, args) => {
          const res = await fetch(handle.url, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
          });
          return ((await res.json()) as { readonly result: McpToolCallResult }).result;
        },
      });
      const r = await proxy.call("orders", {}, { fields: ["status"], budget: 30 });
      expect(r.isError).toBe(false);
      expect(r.content[0]?.text?.startsWith("@")).toBe(true);
    } finally {
      await handle.stop();
    }
  });
});
