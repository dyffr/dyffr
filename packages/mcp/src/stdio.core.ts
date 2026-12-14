import { type JsonObject, type JsonValue, type TransportApp, decodeUtf8, isJsonObject, parseJsonValue } from "@dyffr/contracts";
import type { McpStdioOptions, McpTransportDeps } from "./mcp.types";
import { executeToolCallRpcCore, extractCallParamsCore, handleStaticRpcCore, rpcErrPayload, rpcOkPayload } from "./rpc.core";

function rpcOk(id: JsonValue, result: object): string {
  return JSON.stringify(rpcOkPayload(id, result));
}

function rpcErr(id: JsonValue, code: number, message: string): string {
  return JSON.stringify(rpcErrPayload(id, code, message));
}

async function handleRpcMessage(
  app: TransportApp,
  rawMsg: JsonObject,
  deps: McpTransportDeps,
  options: McpStdioOptions | undefined,
  emitLine: (line: string) => void,
): Promise<string | null> {
  const method = rawMsg["method"];
  const id = rawMsg["id"];
  if (rawMsg["jsonrpc"] !== "2.0" || typeof method !== "string") return id !== undefined ? rpcErr(id, -32600, "Invalid Request") : null;
  if (id === undefined) return null;
  const staticRes = handleStaticRpcCore(app, method, options?.protocolVersion ?? "2024-11-05", deps);
  if (staticRes !== null) return rpcOk(id, staticRes);
  if (method === "tools/call") {
    const params = extractCallParamsCore(rawMsg);
    if (params === null) return rpcErr(id, -32602, "Invalid tools/call params");
    const res = await executeToolCallRpcCore(app, params, deps, options?.authHeader, options?.headers, (ev) =>
      emitLine(JSON.stringify(ev)),
    );
    return rpcOk(id, res);
  }
  return rpcErr(id, -32601, `Method not found: ${method}`);
}

export async function serveMcpStdioCore(app: TransportApp, options: McpStdioOptions | undefined, deps: McpTransportDeps): Promise<void> {
  const reader = Bun.stdin.stream().getReader();
  let buffer = "";
  const writeLine = (line: string): void => {
    process.stdout.write(`${line}\n`);
  };
  while (true) {
    const chunk = await reader.read();
    if (chunk.done) break;
    buffer += decodeUtf8(chunk.value);
    let nl = buffer.indexOf("\n");
    while (nl !== -1) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (line.length > 0) {
        const parsed = parseJsonValue(line);
        if (parsed === null || !isJsonObject(parsed)) {
          writeLine(rpcErr(null, -32700, "Parse error"));
        } else {
          const reply = await handleRpcMessage(app, parsed, deps, options, writeLine);
          if (reply !== null) writeLine(reply);
        }
      }
      nl = buffer.indexOf("\n");
    }
  }
}
