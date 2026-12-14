import { type JsonValue, type TransportApp, encodeUtf8, isJsonObject, parseJsonValue } from "@dyffr/contracts";
import type { McpHttpOptions, McpHttpServerHandle, McpTransportDeps } from "./mcp.types";
import {
  type McpCallParams,
  executeToolCallRpcCore,
  extractCallParamsCore,
  handleStaticRpcCore,
  rpcErrPayload,
  rpcOkPayload,
} from "./rpc.core";

function headersToRecord(headers: Headers): Readonly<Record<string, string>> {
  const entries: [string, string][] = [];
  headers.forEach((value, key) => entries.push([key, value]));
  return Object.fromEntries(entries);
}

function rpcError(id: JsonValue, code: number, message: string, init?: ResponseInit): Response {
  return Response.json(rpcErrPayload(id, code, message), init);
}

function invokeToolCallSse(
  app: TransportApp,
  deps: McpTransportDeps,
  params: McpCallParams,
  reqHeaders: Readonly<Record<string, string>>,
  id: JsonValue,
): Response {
  const stream = new ReadableStream<Uint8Array>({
    start: async (controller) => {
      const sendEvent = (payload: object): void => controller.enqueue(encodeUtf8(`data: ${JSON.stringify(payload)}\n\n`));
      try {
        const result = await executeToolCallRpcCore(app, params, deps, reqHeaders["authorization"], reqHeaders, sendEvent);
        sendEvent(rpcOkPayload(id, result));
      } catch (err) {
        sendEvent(rpcErrPayload(id, -32603, err instanceof Error ? err.message : "Internal error"));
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
      const parsed = parseJsonValue(await req.text());
      if (parsed === null || !isJsonObject(parsed)) return rpcError(null, -32700, "Parse error", { status: 400 });
      const method = parsed["method"];
      const hasId = Object.hasOwn(parsed, "id") && parsed["id"] !== undefined;
      const id = hasId ? (parsed["id"] ?? null) : null;
      if (parsed["jsonrpc"] !== "2.0" || typeof method !== "string") return rpcError(id, -32600, "Invalid Request");
      if (!hasId) return new Response(null, { status: 202 });
      const staticRes = handleStaticRpcCore(app, method, "2024-11-05", deps);
      if (staticRes !== null) return Response.json(rpcOkPayload(id, staticRes));
      if (method !== "tools/call") return rpcError(id, -32601, `Method not found: ${method}`);
      const params = extractCallParamsCore(parsed);
      if (params === null) return rpcError(id, -32602, "Invalid params");
      const reqHeaders = headersToRecord(req.headers);
      if (!(req.headers.get("accept") ?? "").includes("text/event-stream")) {
        const result = await executeToolCallRpcCore(app, params, deps, reqHeaders["authorization"], reqHeaders, () => {});
        return Response.json(rpcOkPayload(id, result));
      }
      return invokeToolCallSse(app, deps, params, reqHeaders, id);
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
