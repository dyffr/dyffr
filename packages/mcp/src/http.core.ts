import { type JsonValue, type TransportApp, encodeUtf8 } from "@dyffr/contracts";
import type { McpHttpOptions, McpHttpServerHandle, McpTransportDeps } from "./mcp.types";
import {
  type McpCallParams,
  executeToolCallRpcCore,
  extractCallParamsCore,
  handleStaticRpcCore,
  parseJsonRpcRequestCore,
  rpcErrPayload,
  rpcOkPayload,
  serializeRpcPayloadCore,
} from "./rpc.core";

function headersToRecord(headers: Headers): Readonly<Record<string, string>> {
  const entries: [string, string][] = [];
  headers.forEach((value, key) => entries.push([key, value]));
  return Object.fromEntries(entries);
}

function rpcJsonResponse(
  payload: { readonly jsonrpc: "2.0"; readonly id: JsonValue; readonly result?: object; readonly error?: object },
  rawIdToken: string | null,
  init?: ResponseInit,
): Response {
  return new Response(serializeRpcPayloadCore(payload, rawIdToken), {
    ...init,
    headers: { "content-type": "application/json; charset=utf-8", ...(init?.headers ?? {}) },
  });
}

function invokeToolCallSse(
  app: TransportApp,
  deps: McpTransportDeps,
  params: McpCallParams,
  reqHeaders: Readonly<Record<string, string>>,
  id: JsonValue,
  rawIdToken: string | null,
): Response {
  const stream = new ReadableStream<Uint8Array>({
    start: async (controller) => {
      const sendEvent = (payload: object): void => controller.enqueue(encodeUtf8(`data: ${JSON.stringify(payload)}\n\n`));
      try {
        const result = await executeToolCallRpcCore(app, params, deps, reqHeaders["authorization"], reqHeaders, sendEvent);
        controller.enqueue(encodeUtf8(`data: ${serializeRpcPayloadCore(rpcOkPayload(id, result), rawIdToken)}\n\n`));
      } catch (err) {
        controller.enqueue(
          encodeUtf8(
            `data: ${serializeRpcPayloadCore(rpcErrPayload(id, -32603, err instanceof Error ? err.message : "Internal error"), rawIdToken)}\n\n`,
          ),
        );
      } finally {
        controller.close();
      }
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
}

export async function serveMcpHttpCore(
  app: TransportApp,
  options: McpHttpOptions | undefined,
  deps: McpTransportDeps,
): Promise<McpHttpServerHandle> {
  const targetPath = options?.path ?? "/mcp";
  const server = Bun.serve({
    port: options?.port ?? 0,
    hostname: options?.hostname ?? "127.0.0.1",
    fetch: async (req: Request): Promise<Response> => {
      const url = new URL(req.url);
      if (url.pathname !== targetPath) return new Response("Not Found", { status: 404 });
      if (req.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
      const reqParsed = parseJsonRpcRequestCore(await req.text());
      if (reqParsed.kind === "parse_error") return rpcJsonResponse(rpcErrPayload(null, -32700, "Parse error"), null, { status: 400 });
      if (reqParsed.kind === "invalid_request")
        return rpcJsonResponse(rpcErrPayload(reqParsed.id, -32600, "Invalid Request"), reqParsed.rawIdToken);
      if (reqParsed.kind === "notification") return new Response(null, { status: 202 });
      const { id, rawIdToken, method, msg } = reqParsed;
      const staticRes = handleStaticRpcCore(app, method, "2024-11-05", deps);
      if (staticRes !== null) return rpcJsonResponse(rpcOkPayload(id, staticRes), rawIdToken);
      if (method !== "tools/call") return rpcJsonResponse(rpcErrPayload(id, -32601, `Method not found: ${method}`), rawIdToken);
      const params = extractCallParamsCore(msg);
      if (params === null) return rpcJsonResponse(rpcErrPayload(id, -32602, "Invalid params"), rawIdToken);
      const reqHeaders = headersToRecord(req.headers);
      if (!(req.headers.get("accept") ?? "").includes("text/event-stream")) {
        const result = await executeToolCallRpcCore(app, params, deps, reqHeaders["authorization"], reqHeaders, () => {});
        return rpcJsonResponse(rpcOkPayload(id, result), rawIdToken);
      }
      return invokeToolCallSse(app, deps, params, reqHeaders, id, rawIdToken);
    },
  });
  return {
    url: `http://${server.hostname ?? "127.0.0.1"}:${String(server.port)}${targetPath}`,
    port: server.port ?? 0,
    stop: async (): Promise<void> => {
      await server.stop(true);
    },
  };
}
