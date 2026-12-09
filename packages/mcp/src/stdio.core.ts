import { type JsonObject, type JsonValue, type TransportApp, decodeUtf8, isJsonObject, parseJsonValue } from "@dyffr/contracts";
import type { McpStdioOptions, McpTransportDeps } from "./mcp.types";

function rpcOk(id: JsonValue, result: object): string {
  return JSON.stringify({ jsonrpc: "2.0", id, result });
}

function rpcErr(id: JsonValue, code: number, message: string): string {
  return JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } });
}

async function handleToolCallRpc(
  app: TransportApp,
  rawMsg: JsonObject,
  id: JsonValue,
  deps: McpTransportDeps,
  options: McpStdioOptions | undefined,
  emitLine: (line: string) => void,
): Promise<string> {
  const params = rawMsg["params"];
  if (params === undefined || !isJsonObject(params)) return rpcErr(id, -32602, "Invalid tools/call params");
  const name = params["name"];
  if (typeof name !== "string") return rpcErr(id, -32602, "Invalid tools/call params");
  const rawArgs = params["arguments"] !== undefined && isJsonObject(params["arguments"]) ? params["arguments"] : {};
  const meta = params["_meta"];
  const progTok = meta !== undefined && isJsonObject(meta) ? meta["progressToken"] : undefined;
  const { args, sync } = deps.extractSync(rawArgs, app.capabilities);
  const result = await app.invoke(
    { command: name, args, sync, traceId: crypto.randomUUID(), authHeader: options?.authHeader, headers: options?.headers },
    (ev) => {
      if (typeof progTok === "string" || typeof progTok === "number") {
        emitLine(JSON.stringify({ jsonrpc: "2.0", ...deps.formatProgress(progTok, ev) }));
      }
    },
  );
  const mapped = deps.mapOutcome(result);
  return rpcOk(id, { isError: mapped.isError, content: mapped.content, ...(mapped._meta ? { _meta: mapped._meta } : {}) });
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
  if (typeof method !== "string") return id !== undefined ? rpcErr(id, -32600, "Invalid Request") : null;
  if (id === undefined) return null;
  if (method === "initialize") {
    return rpcOk(id, {
      protocolVersion: options?.protocolVersion ?? "2024-11-05",
      capabilities: { tools: {} },
      serverInfo: { name: app.name, version: String(app.version) },
    });
  }
  if (method === "tools/list") return rpcOk(id, { tools: deps.buildTools(app) });
  if (method === "tools/call") return handleToolCallRpc(app, rawMsg, id, deps, options, emitLine);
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
