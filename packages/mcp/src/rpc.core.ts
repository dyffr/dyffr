import { DyffrDomainError, type JsonObject, type JsonValue, type TransportApp, isJsonObject } from "@dyffr/contracts";
import type { McpTransportDeps } from "./mcp.types";

export interface McpCallParams {
  readonly name: string;
  readonly args: JsonObject;
  readonly progressToken: string | number | undefined;
}

export function extractCallParamsCore(rawMsg: JsonObject): McpCallParams | null {
  const params = rawMsg["params"];
  if (params === undefined || !isJsonObject(params)) return null;
  const name = params["name"];
  if (typeof name !== "string") return null;
  const rawArgs = params["arguments"] !== undefined && isJsonObject(params["arguments"]) ? params["arguments"] : {};
  const paramMeta = params["_meta"];
  const topMeta = rawMsg["_meta"];
  const meta =
    paramMeta !== undefined && isJsonObject(paramMeta) ? paramMeta : topMeta !== undefined && isJsonObject(topMeta) ? topMeta : undefined;
  const rawTok = meta !== undefined ? meta["progressToken"] : undefined;
  const progressToken = typeof rawTok === "string" || typeof rawTok === "number" ? rawTok : undefined;
  return { name, args: rawArgs, progressToken };
}

export function rpcOkPayload(id: JsonValue, result: object): object {
  return { jsonrpc: "2.0", id, result };
}

export function rpcErrPayload(id: JsonValue, code: number, message: string): object {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

export async function executeToolCallRpcCore(
  app: TransportApp,
  params: McpCallParams,
  deps: McpTransportDeps,
  authHeader: string | undefined,
  headers: Readonly<Record<string, string>> | undefined,
  onProgressEvent: (payload: object) => void,
): Promise<object> {
  const traceId = crypto.randomUUID();
  try {
    const cmdKind = app.commands.find((c) => c.name === params.name)?.kind ?? null;
    const { args, sync } = deps.extractSync(params.args, app.capabilities, cmdKind);
    const res = await app.invoke({ command: params.name, args, sync, traceId, authHeader, headers }, (ev) => {
      if (params.progressToken !== undefined) onProgressEvent({ jsonrpc: "2.0", ...deps.formatProgress(params.progressToken, ev) });
    });
    return deps.mapOutcome(res);
  } catch (err) {
    if (err instanceof DyffrDomainError) {
      process.stderr.write(`${JSON.stringify({ jsonrpc: "2.0", ...deps.formatLog("error", `${err.code}: ${err.message}`, app.name) })}\n`);
      return {
        isError: true,
        _meta: { outcome: "ERROR", retryable: err.retryable, trace_id: traceId },
        content: [
          {
            type: "text",
            text: JSON.stringify({
              code: err.code,
              retryable: err.retryable,
              trace_id: traceId,
              hint: err.details.hint ?? err.message,
            }),
          },
        ],
      };
    }
    const msg = err instanceof Error ? err.message : "Internal execution error";
    process.stderr.write(`${JSON.stringify({ jsonrpc: "2.0", ...deps.formatLog("error", msg, app.name) })}\n`);
    return {
      isError: true,
      _meta: { outcome: "ERROR", retryable: true, trace_id: traceId },
      content: [{ type: "text", text: JSON.stringify({ code: "INTERNAL_ERROR", retryable: true, trace_id: traceId, hint: msg }) }],
    };
  }
}

export function handleStaticRpcCore(app: TransportApp, method: string, protocolVersion: string, deps: McpTransportDeps): object | null {
  if (method === "initialize") {
    return { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: app.name, version: String(app.version) } };
  }
  if (method === "tools/list") return { tools: deps.buildTools(app) };
  if (method === "ping") return {};
  return null;
}
