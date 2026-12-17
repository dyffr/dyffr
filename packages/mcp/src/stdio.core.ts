import { type JsonObject, type JsonValue, type TransportApp, decodeUtf8 } from "@dyffr/contracts";
import type { McpStdioOptions, McpTransportDeps } from "./mcp.types";
import {
  executeToolCallRpcCore,
  extractCallParamsCore,
  handleStaticRpcCore,
  parseJsonRpcRequestCore,
  rpcErrPayload,
  rpcOkPayload,
  serializeRpcPayloadCore,
} from "./rpc.core";

function rpcOk(id: JsonValue, rawIdToken: string | null, result: object): string {
  return serializeRpcPayloadCore(rpcOkPayload(id, result), rawIdToken);
}

function rpcErr(id: JsonValue, rawIdToken: string | null, code: number, message: string): string {
  return serializeRpcPayloadCore(rpcErrPayload(id, code, message), rawIdToken);
}

async function handleRpcMessage(
  app: TransportApp,
  id: JsonValue,
  rawIdToken: string | null,
  method: string,
  rawMsg: JsonObject,
  deps: McpTransportDeps,
  options: McpStdioOptions | undefined,
  emitLine: (line: string) => void,
): Promise<string | null> {
  const staticRes = handleStaticRpcCore(app, method, options?.protocolVersion ?? "2024-11-05", deps);
  if (staticRes !== null) return rpcOk(id, rawIdToken, staticRes);
  if (method === "tools/call") {
    const params = extractCallParamsCore(rawMsg);
    if (params === null) return rpcErr(id, rawIdToken, -32602, "Invalid tools/call params");
    const res = await executeToolCallRpcCore(app, params, deps, options?.authHeader, options?.headers, (ev) =>
      emitLine(JSON.stringify(ev)),
    );
    return rpcOk(id, rawIdToken, res);
  }
  return rpcErr(id, rawIdToken, -32601, `Method not found: ${method}`);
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
        const reqParsed = parseJsonRpcRequestCore(line);
        if (reqParsed.kind === "parse_error") {
          writeLine(rpcErr(null, null, -32700, "Parse error"));
        } else if (reqParsed.kind === "invalid_request") {
          writeLine(rpcErr(reqParsed.id, reqParsed.rawIdToken, -32600, "Invalid Request"));
        } else if (reqParsed.kind === "request") {
          const reply = await handleRpcMessage(
            app,
            reqParsed.id,
            reqParsed.rawIdToken,
            reqParsed.method,
            reqParsed.msg,
            deps,
            options,
            writeLine,
          );
          if (reply !== null) writeLine(reply);
        }
      }
      nl = buffer.indexOf("\n");
    }
  }
}
