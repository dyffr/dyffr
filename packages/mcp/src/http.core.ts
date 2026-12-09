import {
  type AxisFlags,
  type JsonObject,
  type JsonValue,
  type TransportApp,
  type TransportInvocationResult,
  encodeUtf8,
  isJsonObject,
  parseJsonValue,
} from "@dyffr/contracts";
import type { McpHttpOptions, McpHttpServerHandle, McpTransportDeps } from "./mcp.types";

interface McpCallParams {
  readonly name: string;
  readonly args: JsonObject;
  readonly progressToken: JsonValue | undefined;
}

function headersToRecord(headers: Headers): Readonly<Record<string, string>> {
  const entries: [string, string][] = [];
  headers.forEach((value, key) => entries.push([key, value]));
  return Object.fromEntries(entries);
}

function rpcError(id: JsonValue, code: number, message: string, init?: ResponseInit): Response {
  return Response.json({ jsonrpc: "2.0", id, error: { code, message } }, init);
}

function extractCallParams(parsed: JsonObject): McpCallParams | null {
  const params = parsed["params"];
  if (params === undefined || !isJsonObject(params)) return null;
  const name = params["name"];
  if (typeof name !== "string") return null;
  const rawArgs = params["arguments"] !== undefined && isJsonObject(params["arguments"]) ? params["arguments"] : {};
  const meta = params["_meta"];
  const progressToken = meta !== undefined && isJsonObject(meta) ? meta["progressToken"] : undefined;
  return { name, args: rawArgs, progressToken };
}

function isProgressToken(token: JsonValue | undefined): token is string | number {
  return typeof token === "string" || typeof token === "number";
}

function invokeToolCallOnce(
  app: TransportApp,
  params: McpCallParams,
  sync: AxisFlags,
  reqHeaders: Readonly<Record<string, string>>,
): Promise<TransportInvocationResult> {
  return app.invoke({
    command: params.name,
    args: params.args,
    sync,
    traceId: crypto.randomUUID(),
    authHeader: reqHeaders["authorization"],
    headers: reqHeaders,
  });
}

function invokeToolCallSse(
  app: TransportApp,
  deps: McpTransportDeps,
  params: McpCallParams,
  sync: AxisFlags,
  reqHeaders: Readonly<Record<string, string>>,
  id: JsonValue,
): Response {
  const stream = new ReadableStream<Uint8Array>({
    start: async (controller) => {
      const sendEvent = (payload: object): void => controller.enqueue(encodeUtf8(`data: ${JSON.stringify(payload)}\n\n`));
      const res = await app.invoke(
        {
          command: params.name,
          args: params.args,
          sync,
          traceId: crypto.randomUUID(),
          authHeader: reqHeaders["authorization"],
          headers: reqHeaders,
        },
        (ev) => {
          if (isProgressToken(params.progressToken)) sendEvent({ jsonrpc: "2.0", ...deps.formatProgress(params.progressToken, ev) });
        },
      );
      sendEvent({ jsonrpc: "2.0", id, result: deps.mapOutcome(res) });
      controller.close();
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
      const id = parsed["id"] ?? null;
      if (method === "initialize") {
        return Response.json({
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: "2024-11-05",
            capabilities: { tools: {} },
            serverInfo: { name: app.name, version: String(app.version) },
          },
        });
      }
      if (method === "tools/list") {
        return Response.json({ jsonrpc: "2.0", id, result: { tools: deps.buildTools(app) } });
      }
      if (method !== "tools/call") return rpcError(id, -32601, `Method not found: ${String(method)}`);
      const params = extractCallParams(parsed);
      if (params === null) return rpcError(id, -32602, "Invalid params");
      const reqHeaders = headersToRecord(req.headers);
      const { args, sync } = deps.extractSync(params.args, app.capabilities);
      const callParams: McpCallParams = { ...params, args };
      if (!(req.headers.get("accept") ?? "").includes("text/event-stream")) {
        const res = await invokeToolCallOnce(app, callParams, sync, reqHeaders);
        return Response.json({ jsonrpc: "2.0", id, result: deps.mapOutcome(res) });
      }
      return invokeToolCallSse(app, deps, callParams, sync, reqHeaders, id);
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
