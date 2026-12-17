import { DyffrDomainError, type JsonObject, type JsonValue, type TransportApp, isJsonArray, isJsonObject } from "@dyffr/contracts";
import type { McpToolCallResult, McpTransportArgs, McpTransportDeps } from "./mcp.types";

export interface McpCallParams {
  readonly name: string;
  readonly args: JsonObject;
  readonly progressToken: string | number | undefined;
}

type ParsedJsonRpcRequest =
  | { readonly kind: "parse_error" }
  | { readonly kind: "invalid_request"; readonly id: JsonValue; readonly rawIdToken: string | null }
  | { readonly kind: "notification" }
  | {
      readonly kind: "request";
      readonly id: JsonValue;
      readonly rawIdToken: string | null;
      readonly method: string;
      readonly msg: JsonObject;
    };

const INT_LITERAL_RE = /^-?(0|[1-9][0-9]*)$/;

function readJsonStringEnd(text: string, start: number): number {
  let i = start + 1;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === '"') return i + 1;
    i++;
  }
  return text.length;
}

function extractUnsafeIdToken(text: string): string | null {
  let depth = 0;
  let i = 0;
  while (i < text.length) {
    const ch = text.charAt(i);
    if (ch === "{") {
      depth++;
      i++;
      continue;
    }
    if (ch === "}") {
      depth--;
      i++;
      continue;
    }
    if (ch !== '"') {
      i++;
      continue;
    }
    const end = readJsonStringEnd(text, i);
    const isIdKey = depth === 1 && text.slice(i + 1, end - 1) === "id";
    i = end;
    if (!isIdKey) continue;
    while (i < text.length && /\s/.test(text.charAt(i))) i++;
    if (text.charAt(i) !== ":") continue;
    i++;
    while (i < text.length && /\s/.test(text.charAt(i))) i++;
    const numStart = i;
    while (i < text.length && !/[\s,}\]]/.test(text.charAt(i))) i++;
    const tok = text.slice(numStart, i);
    if (INT_LITERAL_RE.test(tok) && !Number.isSafeInteger(Number(tok))) return tok;
    return null;
  }
  return null;
}

function isValidRpcId(val: JsonValue | undefined): val is JsonValue {
  return val === null || typeof val === "string" || (typeof val === "number" && Number.isFinite(val));
}

interface RpcIdFields {
  readonly hasId: boolean;
  readonly validId: boolean;
  readonly safeId: JsonValue;
  readonly rawIdToken: string | null;
}

function extractRpcIdFields(raw: JsonObject, rawText: string): RpcIdFields {
  const hasId = Object.hasOwn(raw, "id") && raw["id"] !== undefined;
  const rawId = hasId ? raw["id"] : null;
  const validId = !hasId || isValidRpcId(rawId);
  const rawIdToken = validId && hasId ? extractUnsafeIdToken(rawText) : null;
  const safeId: JsonValue = validId && hasId && rawId !== undefined ? rawId : null;
  return { hasId, validId, safeId, rawIdToken };
}

export function parseJsonRpcRequestCore(rawText: string): ParsedJsonRpcRequest {
  let raw: JsonValue;
  try {
    raw = JSON.parse(rawText);
  } catch {
    return { kind: "parse_error" };
  }
  if (!isJsonObject(raw)) return { kind: "invalid_request", id: null, rawIdToken: null };
  const { hasId, validId, safeId, rawIdToken } = extractRpcIdFields(raw, rawText);
  const method = raw["method"];
  const params = raw["params"];
  const validParams = params === undefined || isJsonObject(params) || isJsonArray(params);
  if (raw["jsonrpc"] !== "2.0" || typeof method !== "string" || !validId || !validParams) {
    return { kind: "invalid_request", id: safeId, rawIdToken };
  }
  if (!hasId) return { kind: "notification" };
  return { kind: "request", id: safeId, rawIdToken, method, msg: raw };
}

export function serializeRpcPayloadCore(
  payload: { readonly jsonrpc: "2.0"; readonly id: JsonValue; readonly result?: object; readonly error?: object },
  rawIdToken: string | null,
): string {
  if (rawIdToken === null) return JSON.stringify(payload);
  const rest = JSON.stringify(payload.result !== undefined ? { result: payload.result } : { error: payload.error });
  return `{"jsonrpc":"2.0","id":${rawIdToken},${rest.slice(1)}`;
}

function emitRpcDiagnostic(appName: string, data: string, deps: McpTransportDeps, onNotify: (payload: object) => void): void {
  const logLine = { jsonrpc: "2.0", ...deps.formatLog("error", data, appName) };
  onNotify(logLine);
  process.stderr.write(`${JSON.stringify(logLine)}\n`);
}

export function extractCallParamsCore(rawMsg: JsonObject): McpCallParams | null {
  const params = rawMsg["params"];
  if (params === undefined || !isJsonObject(params)) return null;
  const name = params["name"];
  if (typeof name !== "string") return null;
  const rawArgs = params["arguments"] !== undefined && isJsonObject(params["arguments"]) ? params["arguments"] : {};
  const paramMeta = params["_meta"];
  const topMeta = rawMsg["_meta"];
  let meta: JsonObject | undefined;
  if (paramMeta !== undefined && isJsonObject(paramMeta)) {
    meta = paramMeta;
  } else if (topMeta !== undefined && isJsonObject(topMeta)) {
    meta = topMeta;
  }
  const rawTok = meta !== undefined ? meta["progressToken"] : undefined;
  const progressToken = typeof rawTok === "string" || typeof rawTok === "number" ? rawTok : undefined;
  return { name, args: rawArgs, progressToken };
}

export function rpcOkPayload(id: JsonValue, result: object): { readonly jsonrpc: "2.0"; readonly id: JsonValue; readonly result: object } {
  return { jsonrpc: "2.0", id, result };
}

export function rpcErrPayload(
  id: JsonValue,
  code: number,
  message: string,
): { readonly jsonrpc: "2.0"; readonly id: JsonValue; readonly error: object } {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

export async function executeToolCallRpcCore(
  app: TransportApp,
  params: McpCallParams,
  deps: McpTransportDeps,
  authHeader: string | undefined,
  headers: Readonly<Record<string, string>> | undefined,
  onProgressEvent: (payload: object) => void,
): Promise<McpToolCallResult | object> {
  const traceId = crypto.randomUUID();
  try {
    const cmdKind = app.commands.find((c) => c.name === params.name)?.kind ?? null;
    const { args, sync } = deps.extractSync(params.args, app.capabilities, cmdKind);
    const res = await app.invoke({ command: params.name, args, sync, traceId, authHeader, headers }, (ev) => {
      if (params.progressToken !== undefined) onProgressEvent({ jsonrpc: "2.0", ...deps.formatProgress(params.progressToken, ev) });
    });
    if (res.outcome === "ERROR") {
      const errMsg = `${res.error?.code ?? "ERROR"}: ${res.error?.hint ?? "Tool invocation error"}`;
      emitRpcDiagnostic(app.name, errMsg, deps, onProgressEvent);
    }
    return deps.mapOutcome(res);
  } catch (err) {
    if (err instanceof DyffrDomainError) {
      emitRpcDiagnostic(app.name, `${err.code}: ${err.message}`, deps, onProgressEvent);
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
    emitRpcDiagnostic(app.name, msg, deps, onProgressEvent);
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

export function parseMcpTransportArgsCore(argv: readonly string[], toolName: string): McpTransportArgs {
  let http = false;
  let port: number | null = null;
  const mcpIdx = argv.indexOf("mcp");
  const start = mcpIdx >= 0 ? mcpIdx + 1 : 2;
  for (let i = start; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--http") {
      http = true;
      continue;
    }
    if (arg === "--port") {
      const raw = argv[i + 1];
      const parsed = raw !== undefined ? Number(raw) : Number.NaN;
      if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
        return { mode: "invalid", hint: `usage: ${toolName} mcp [--http --port <1-65535>] (--port needs an integer 1-65535)` };
      }
      port = parsed;
      i++;
      continue;
    }
    return { mode: "invalid", hint: `usage: ${toolName} mcp [--http --port <1-65535>] (unknown flag "${arg}")` };
  }
  if (http) return { mode: "http", port: port ?? 0 };
  if (port !== null) return { mode: "invalid", hint: `usage: ${toolName} mcp [--http --port <1-65535>] (--port requires --http)` };
  return { mode: "stdio" };
}
