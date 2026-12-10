import { type AxisFlags, type JsonObject, type ViewSig, blake3Digest, encodeBase64Url, encodeUtf8 } from "@dyffr/contracts";
import type { McpClientProxy, McpClientProxyOptions, McpToolCallResult } from "./mcp.types";

interface ProxyEntry {
  readonly token: string;
  readonly entities: ReadonlyMap<string, JsonObject>;
}

type FrameApplier = (prev: ReadonlyMap<string, JsonObject>, frameText: string, keyField: string) => ReadonlyMap<string, JsonObject>;

type AttestationComputer = (entities: readonly JsonObject[], keyField: string, viewSig: ViewSig | null) => string;

function parseHeaderToken(firstLine: string): string | null {
  if (!firstLine.startsWith("@")) return null;
  return firstLine.slice(1).trim();
}

function entityKey(rest: string): string {
  const space = rest.indexOf(" ");
  return space === -1 ? rest : rest.slice(0, space);
}

function applyBigFrame(lines: readonly string[], keyField: string): ReadonlyMap<string, JsonObject> {
  const next = new Map<string, JsonObject>();
  for (const line of lines.slice(1)) {
    if (line.startsWith("+ ") || line.startsWith("!big ")) {
      const rest = line.replace(/^(\+ |!big )/, "");
      const key = entityKey(rest);
      next.set(key, { [keyField]: key, raw: rest });
    }
  }
  return next;
}

function applyDeltaFrame(
  prev: ReadonlyMap<string, JsonObject>,
  lines: readonly string[],
  keyField: string,
): ReadonlyMap<string, JsonObject> {
  const next = new Map(prev);
  for (const line of lines.slice(1)) {
    if (line.startsWith("... ") || line.startsWith("< ")) continue;
    if (line.startsWith("- ")) {
      const k = line.slice(2).trim();
      const collapseMatch = /^(.*)\*\s+\([0-9]+\)$/.exec(k);
      if (collapseMatch?.[1] !== undefined) {
        for (const existingKey of [...next.keys()]) {
          if (existingKey.startsWith(collapseMatch[1])) next.delete(existingKey);
        }
      } else if (!k.includes("*")) {
        next.delete(k);
      }
    } else if (line.startsWith("+ ") || line.startsWith("> ")) {
      const rest = line.slice(2);
      const key = entityKey(rest);
      next.set(key, { [keyField]: key, raw: rest });
    } else if (line.startsWith("~ ")) {
      const rest = line.slice(2);
      const key = entityKey(rest);
      const prevObj = next.get(key) ?? { [keyField]: key };
      const prevRaw = typeof prevObj["raw"] === "string" ? prevObj["raw"] : "";
      next.set(key, { ...prevObj, raw: `${prevRaw}|${rest.slice(key.length).trim()}` });
    }
  }
  return next;
}

function replaceTokenCas(token: string, newCas: string): string {
  const tilde = token.indexOf("~");
  const head = tilde === -1 ? token : token.slice(0, tilde);
  const tail = tilde === -1 ? "" : token.slice(tilde);
  const colon = head.lastIndexOf(":");
  if (colon === -1) return token;
  return `${head.slice(0, colon + 1)}${newCas}${tail}`;
}

function defaultApplyFrame(prev: ReadonlyMap<string, JsonObject>, frameText: string, keyField: string): ReadonlyMap<string, JsonObject> {
  const trimmed = frameText.trim();
  if (trimmed.startsWith("=")) return prev;
  const lines = trimmed.split("\n");
  const firstLine = lines[0] ?? "";
  if (firstLine.startsWith("?!") || firstLine.startsWith("? ")) return prev;
  if (firstLine.includes("/")) return applyBigFrame(lines, keyField);
  return applyDeltaFrame(prev, lines, keyField);
}

function defaultComputeAttestation(entities: readonly JsonObject[], keyField: string): string {
  const keys = entities.map((e) => String(e[keyField] ?? "")).toSorted();
  const root = encodeBase64Url(blake3Digest(encodeUtf8(keys.join("\0")), 16)).slice(0, 8);
  return `${root}:${String(entities.length)}`;
}

function setIfDefined(payload: Record<string, JsonObject[string]>, key: string, value: JsonObject[string] | undefined): void {
  if (value !== undefined) payload[key] = value;
}

function buildSyncPayload(
  sync: AxisFlags | undefined,
  existing: ProxyEntry | undefined,
  keyField: string,
  computeAttest: AttestationComputer,
): Record<string, JsonObject[string]> {
  const payload: Record<string, JsonObject[string]> = {};
  setIfDefined(payload, "since", sync?.since ?? existing?.token);
  if (sync?.have !== undefined) payload["have"] = sync.have;
  else if (existing !== undefined) payload["have"] = computeAttest([...existing.entities.values()], keyField, null);
  setIfDefined(payload, "fields", sync?.fields);
  setIfDefined(payload, "budget", sync?.budget);
  setIfDefined(payload, "after", sync?.after);
  setIfDefined(payload, "if_state", sync?.ifState);
  setIfDefined(payload, "op_id", sync?.opId);
  setIfDefined(payload, "plan", sync?.plan);
  setIfDefined(payload, "until", sync?.until);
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
  const applyFrame = options.applyFrame ?? defaultApplyFrame;
  const computeAttest = options.computeAttestation ?? ((entities: readonly JsonObject[]) => defaultComputeAttestation(entities, keyField));
  const states = new Map<string, ProxyEntry>();
  return {
    call: async (name: string, args: JsonObject, sync?: AxisFlags): Promise<McpToolCallResult> => {
      const existing = states.get(name);
      const syncPayload = buildSyncPayload(sync, existing, keyField, computeAttest);
      const payload = Object.keys(syncPayload).length > 0 ? { ...args, _sync: syncPayload } : args;
      const result = await options.callTool(name, payload);
      updateProxyState(states, name, existing, result, keyField, applyFrame);
      return result;
    },
    resetCache: (): void => {
      states.clear();
    },
  };
}
