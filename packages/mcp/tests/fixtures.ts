import { join } from "node:path";
import {
  type JsonObject,
  type JsonValue,
  PROTOCOL_VERSION,
  type TransportApp,
  type TransportCommandSpec,
  type TransportInvocationResult,
  isJsonObject,
} from "@dyffr/contracts";
import type { McpToolCallResult } from "../src/index";
import type { McpTransportDeps } from "../src/mcp.types";

export interface RpcWire {
  readonly id?: JsonValue;
  readonly error?: { readonly code?: number; readonly message?: string };
  readonly result?: McpToolCallResult;
}

export async function postJsonRpc(
  url: string,
  rawBody: string,
  headers: Record<string, string> = {},
): Promise<{ readonly status: number; readonly headers: Headers; readonly raw: string }> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: rawBody });
  return { status: res.status, headers: res.headers, raw: await res.text() };
}

function isMcpToolCallResult(value: JsonObject): value is McpToolCallResult & JsonObject {
  return value["isError"] !== undefined && value["content"] !== undefined;
}

export async function callMcpTool<T extends object>(
  url: string,
  name: string,
  args: T,
  headers: Record<string, string> = {},
): Promise<McpToolCallResult> {
  const { raw } = await postJsonRpc(
    url,
    JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    headers,
  );
  const parsed: JsonValue = JSON.parse(raw);
  if (!isJsonObject(parsed)) throw new TypeError("mcp tools/call response is not a JSON object");
  const result = parsed["result"];
  if (result === undefined || !isJsonObject(result)) throw new TypeError("mcp tools/call response is missing a result envelope");
  if (!isMcpToolCallResult(result)) throw new TypeError("mcp tools/call result envelope malformed");
  return result;
}

interface ShopStdioHandle {
  readonly writeRaw: (raw: string) => void;
  readonly send: (msg: object) => void;
  readonly readUntil: (done: (collected: readonly string[]) => boolean, timeoutMs?: number) => Promise<string[]>;
  readonly close: () => Promise<void>;
}

export function spawnShopStdio(storeOpts?: { readonly cacheDir: string; readonly stateDir: string }): ShopStdioHandle {
  const shopWire = join(import.meta.dir, "../../../examples/shop/src/shop.wire");
  const mcpIdx = join(import.meta.dir, "../src/index");
  const arg = storeOpts === undefined ? "" : JSON.stringify(storeOpts);
  const script = `import { createShopApp } from ${JSON.stringify(shopWire)}; import { serveMcpStdio } from ${JSON.stringify(mcpIdx)}; await serveMcpStdio(createShopApp(${arg}), {});`;
  const proc = Bun.spawn(["bun", "-e", script], { stdout: "pipe", stdin: "pipe", stderr: "pipe" });
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  const lines: string[] = [];

  const writeRaw = (raw: string): void => {
    void proc.stdin.write(`${raw}\n`);
    void proc.stdin.flush();
  };
  const send = (msg: object): void => writeRaw(JSON.stringify(msg));
  const readUntil = async (done: (collected: readonly string[]) => boolean, timeoutMs = 15_000): Promise<string[]> => {
    const timer = setTimeout(() => proc.kill(), timeoutMs);
    try {
      while (!done(lines)) {
        const chunk = await reader.read();
        if (chunk.done) break;
        for (const line of decoder.decode(chunk.value).split("\n")) {
          if (line.trim().length > 0) lines.push(line);
        }
      }
    } finally {
      clearTimeout(timer);
    }
    return lines;
  };
  const close = async (): Promise<void> => {
    proc.kill();
    await proc.exited;
  };
  return { writeRaw, send, readUntil, close };
}

const echoSpec: TransportCommandSpec = {
  name: "echo",
  kind: "query",
  requireOpId: false,
  argKeys: ["msg"],
  inputSchema: { type: "object", properties: { msg: { type: "string" } } },
};

export function makeFakeMcpApp(invoke: TransportApp["invoke"]): TransportApp {
  return {
    name: "fake-svc",
    version: PROTOCOL_VERSION,
    capabilities: { baseline: true, merkle: true, wal: true, gate: true },
    commands: [echoSpec],
    invoke,
  };
}

export const okRpcResult: TransportInvocationResult = {
  outcome: "OK",
  exitCode: 0,
  frame: { kind: "snapshot", token: "t1", text: "@t1:1\n+ r1 v=1", json: "{}" },
};

export const testRpcDeps: McpTransportDeps = {
  buildTools: () => [{ name: "echo", description: "echo tool", inputSchema: { type: "object", properties: {} } }],
  extractSync: (args) => ({ args, sync: { format: "compact" } }),
  mapOutcome: (res) => ({ isError: res.outcome !== "OK", content: [{ type: "text", text: res.frame?.text ?? "" }] }),
  formatProgress: (token, ev) => ({
    method: "notifications/progress",
    params: { progressToken: token, progress: ev.progress, message: ev.message },
  }),
  formatLog: (level, data, logger) => ({ method: "notifications/message", params: { level, data, logger } }),
};
