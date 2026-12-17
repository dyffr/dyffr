import {
  type AxisFlags,
  type JsonObject,
  type JsonValue,
  PROTOCOL_VERSION,
  type ViewSig,
  compareUtf8,
  isJsonArray,
} from "@dyffr/contracts";
import type { McpClientProxy, McpClientProxyOptions, McpToolCallResult } from "./mcp.types";
import { defaultApplyFrame, defaultComputeAttestation, parseHeaderToken, replaceTokenCas } from "./proxy-frame.core";

interface ProxyEntry {
  readonly token: string;
  readonly entities: ReadonlyMap<string, JsonObject>;
}

type FrameApplier = (prev: ReadonlyMap<string, JsonObject>, frameText: string, keyField: string) => ReadonlyMap<string, JsonObject>;

type AttestationComputer = (entities: readonly JsonObject[], keyField: string, viewSig: ViewSig | null) => string;

function setIfDefined(payload: Record<string, JsonObject[string]>, key: string, value: JsonObject[string] | undefined): void {
  if (value !== undefined) payload[key] = value;
}

function canonicalizeValue(value: JsonValue): JsonValue {
  if (isJsonArray(value)) return value.map((item) => canonicalizeValue(item));
  if (typeof value === "object" && value !== null) {
    const sorted = Object.entries(value)
      .filter((entry): entry is [string, JsonValue] => entry[1] !== undefined)
      .toSorted(([a], [b]) => compareUtf8(a, b))
      .map(([k, v]): [string, JsonValue] => [k, canonicalizeValue(v)]);
    return Object.fromEntries(sorted);
  }
  return value;
}

function buildSyncPayload(
  sync: AxisFlags | undefined,
  existing: ProxyEntry | undefined,
  keyField: string,
  isMutate: boolean,
  computeAttest: AttestationComputer,
): Record<string, JsonObject[string]> {
  const payload: Record<string, JsonObject[string]> = {};
  if (!isMutate) {
    setIfDefined(payload, "since", sync?.since ?? existing?.token);
    if (sync?.have !== undefined) payload["have"] = sync.have;
    else if (existing !== undefined) payload["have"] = computeAttest([...existing.entities.values()], keyField, null);
  }
  setIfDefined(payload, "repair", sync?.repair);
  setIfDefined(payload, "fields", sync?.fields);
  setIfDefined(payload, "budget", sync?.budget);
  setIfDefined(payload, "after", sync?.after);
  setIfDefined(payload, "if_state", sync?.ifState);
  setIfDefined(payload, "op_id", sync?.opId);
  setIfDefined(payload, "plan", sync?.plan);
  setIfDefined(payload, "allow_racy_cas", sync?.allowRacyCas);
  setIfDefined(payload, "until", sync?.until);
  if (sync?.timeoutMs !== undefined) payload["timeout"] = `${String(sync.timeoutMs)}ms`;
  return payload;
}

function updateProxyState(
  states: Map<string, ProxyEntry>,
  name: string,
  existing: ProxyEntry | undefined,
  result: McpToolCallResult,
  keyField: string,
  applyFrame: FrameApplier,
): void {
  const text = result.content[0]?.text;
  if (!result.isError && text !== undefined && !text.startsWith("=")) {
    const tok = parseHeaderToken(text.split("\n")[0] ?? "");
    const prevMap = existing?.entities ?? new Map<string, JsonObject>();
    const nextMap = applyFrame(prevMap, text, keyField);
    if (tok !== null) states.set(name, { token: tok, entities: nextMap });
    return;
  }
  if (!result.isError && text !== undefined && text.startsWith("=:") && existing !== undefined) {
    const newCas = text.slice(2).trim();
    states.set(name, { ...existing, token: replaceTokenCas(existing.token, newCas) });
  }
}

export function createMcpClientProxyCore(options: McpClientProxyOptions): McpClientProxy {
  const keyField = options.keyField ?? "id";
  const protocolVer = options.protocolVer ?? PROTOCOL_VERSION;
  const applyFrame = options.applyFrame ?? defaultApplyFrame;
  const computeAttest =
    options.computeAttestation ?? ((entities: readonly JsonObject[]) => defaultComputeAttestation(entities, keyField, protocolVer));
  const states = new Map<string, ProxyEntry>();
  return {
    call: async (name: string, args: JsonObject, sync?: AxisFlags): Promise<McpToolCallResult> => {
      const isMutate =
        (options.mutateTools?.includes(name) ?? false) ||
        sync?.ifState !== undefined ||
        sync?.opId !== undefined ||
        sync?.plan === true ||
        sync?.allowRacyCas === true ||
        sync?.until !== undefined;
      const cacheKey = `${name}:${JSON.stringify(canonicalizeValue(args))}`;
      const existing = isMutate ? undefined : states.get(cacheKey);
      const syncPayload = buildSyncPayload(sync, existing, keyField, isMutate, computeAttest);
      const payload = Object.keys(syncPayload).length > 0 ? { ...args, _sync: syncPayload } : args;
      const result = await options.callTool(name, payload);
      if (!isMutate) updateProxyState(states, cacheKey, existing, result, keyField, applyFrame);
      return result;
    },
    resetCache: (): void => {
      states.clear();
    },
  };
}
