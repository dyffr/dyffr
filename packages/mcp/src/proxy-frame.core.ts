import {
  type JsonObject,
  type JsonValue,
  type ProtocolVersion,
  WIRE_PREFIX_CHARS,
  blake3Digest,
  compareUtf8,
  concatBytes,
  encodeBase64Url,
  encodeCbor,
  encodeUtf8,
  toHex,
} from "@dyffr/contracts";

interface TrieItem {
  readonly key: string;
  readonly hexPath: string;
  readonly leafHash: string;
}

export function parseHeaderToken(firstLine: string): string | null {
  if (!firstLine.startsWith("@")) return null;
  return firstLine.slice(1).trim();
}

function skipWs(text: string, pos: number): number {
  let i = pos;
  while (i < text.length && text.charAt(i) === " ") i++;
  return i;
}

function parseQuotedString(text: string, pos: number): { readonly val: string; readonly next: number } {
  let i = pos + 1;
  while (i < text.length) {
    if (text.charAt(i) === "\\") {
      i += 2;
      continue;
    }
    if (text.charAt(i) === '"') {
      const parsed: JsonValue = JSON.parse(text.slice(pos, i + 1));
      return { val: typeof parsed === "string" ? parsed : text.slice(pos), next: i + 1 };
    }
    i++;
  }
  return { val: text.slice(pos), next: text.length };
}

function parseWireValue(text: string, pos: number): { readonly val: JsonValue; readonly next: number } {
  const ch = text.charAt(pos);
  if (ch === '"') return parseQuotedString(text, pos);
  if (ch === "{") return parseWireMap(text, pos);
  if (ch === "[") return parseWireArray(text, pos);
  let end = pos;
  while (end < text.length && ![" ", ",", "}", "]"].includes(text.charAt(end))) end++;
  const tok = text.slice(pos, end);
  if (tok === "true") return { val: true, next: end };
  if (tok === "false") return { val: false, next: end };
  if (tok === "null") return { val: null, next: end };
  const num = Number(tok);
  return { val: Number.isFinite(num) && tok.length > 0 ? num : tok, next: end };
}

function parseWireArray(text: string, pos: number): { readonly val: readonly JsonValue[]; readonly next: number } {
  const out: JsonValue[] = [];
  let i = pos + 1;
  while (i < text.length) {
    if (text.charAt(i) === "]") return { val: out, next: i + 1 };
    const item = parseWireValue(text, i);
    out.push(item.val);
    i = text.charAt(item.next) === "," ? item.next + 1 : item.next;
  }
  return { val: out, next: i };
}

function parseWireKey(text: string, pos: number): { readonly key: string; readonly next: number } {
  if (text.charAt(pos) === '"') {
    const q = parseQuotedString(text, pos);
    return { key: q.val, next: q.next };
  }
  const eq = text.indexOf("=", pos);
  return eq === -1 ? { key: text.slice(pos), next: text.length } : { key: text.slice(pos, eq), next: eq };
}

function parseWireMap(text: string, pos: number): { readonly val: JsonObject; readonly next: number } {
  const entries: [string, JsonValue][] = [];
  let i = pos + 1;
  while (i < text.length) {
    if (text.charAt(i) === "}") return { val: Object.fromEntries(entries), next: i + 1 };
    const k = parseWireKey(text, i);
    if (text.charAt(k.next) !== "=") break;
    const v = parseWireValue(text, k.next + 1);
    entries.push([k.key, v.val]);
    i = text.charAt(v.next) === "," ? v.next + 1 : v.next;
  }
  return { val: Object.fromEntries(entries), next: i };
}

function parseEntityAttrs(attrsText: string, keyField: string, key: string): JsonObject {
  const entries: [string, JsonValue][] = [[keyField, key]];
  let i = skipWs(attrsText, 0);
  while (i < attrsText.length) {
    const k = parseWireKey(attrsText, i);
    if (attrsText.charAt(k.next) !== "=") break;
    const v = parseWireValue(attrsText, k.next + 1);
    entries.push([k.key, v.val]);
    i = skipWs(attrsText, v.next);
  }
  return Object.fromEntries(entries);
}

function decodePointer(pointer: string): readonly string[] {
  return pointer
    .slice(1)
    .split("/")
    .map((s) => s.replaceAll("~1", "/").replaceAll("~0", "~"));
}

function applyPointerOp(obj: JsonObject, pointer: string, op: "set" | "del", val?: JsonValue): JsonObject {
  const segs = decodePointer(pointer);
  const walk = (curr: JsonObject, idx: number): JsonObject => {
    const seg = segs[idx];
    if (seg === undefined) return curr;
    const entries = Object.entries(curr).filter(([k]) => k !== seg);
    if (idx === segs.length - 1) {
      if (op === "set" && val !== undefined) entries.push([seg, val]);
      return Object.fromEntries(entries);
    }
    const child = curr[seg];
    const nextChild = isJsonObjectValue(child) ? child : {};
    entries.push([seg, walk(nextChild, idx + 1)]);
    return Object.fromEntries(entries);
  };
  return walk(obj, 0);
}

function isJsonObjectValue(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function entityKey(rest: string): string {
  const space = rest.indexOf(" ");
  return space === -1 ? rest : rest.slice(0, space);
}

function applyBigFrame(lines: readonly string[], keyField: string): ReadonlyMap<string, JsonObject> {
  const next = new Map<string, JsonObject>();
  for (const line of lines.slice(1)) {
    if (line.startsWith("... ")) continue;
    if (line.startsWith("+ ") || line.startsWith("!big ")) {
      const rest = line.replace(/^(\+ |!big )/, "");
      const key = entityKey(rest);
      next.set(key, parseEntityAttrs(rest.slice(key.length), keyField, key));
    }
  }
  return next;
}

function applyTildeLine(next: Map<string, JsonObject>, line: string, keyField: string): void {
  const rest = line.slice(2);
  const key = entityKey(rest);
  const opBody = rest.slice(key.length).trimStart();
  const prevObj = next.get(key) ?? { [keyField]: key };
  if (opBody.startsWith("+/")) {
    const sp = opBody.indexOf(" ");
    const ptr = sp === -1 ? opBody.slice(1) : opBody.slice(1, sp);
    const val = sp === -1 ? null : parseWireValue(opBody, sp + 1).val;
    next.set(key, applyPointerOp(prevObj, ptr, "set", val));
  } else if (opBody.startsWith("-/")) {
    next.set(key, applyPointerOp(prevObj, opBody.slice(1), "del"));
  } else if (opBody.startsWith("/")) {
    const sep = opBody.indexOf(": ");
    if (sep !== -1) {
      const prevParsed = parseWireValue(opBody, sep + 2);
      if (opBody.charAt(prevParsed.next) === "\u2192") {
        const nextVal = parseWireValue(opBody, prevParsed.next + 1).val;
        next.set(key, applyPointerOp(prevObj, opBody.slice(0, sep), "set", nextVal));
      }
    }
  }
}

function applyDeltaFrame(
  prev: ReadonlyMap<string, JsonObject>,
  lines: readonly string[],
  keyField: string,
): ReadonlyMap<string, JsonObject> {
  const next = new Map(prev);
  for (const line of lines.slice(1)) {
    if (line.startsWith("... ")) continue;
    if (line.startsWith("< ")) {
      const hideCount = Number(line.slice(2).trim());
      const keys = [...next.keys()];
      for (const dropped of keys.slice(Math.max(0, keys.length - hideCount))) next.delete(dropped);
      continue;
    }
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
      next.set(key, parseEntityAttrs(rest.slice(key.length), keyField, key));
    } else if (line.startsWith("~ ")) {
      applyTildeLine(next, line, keyField);
    }
  }
  return next;
}

export function replaceTokenCas(token: string, newCas: string): string {
  const tilde = token.indexOf("~");
  const head = tilde === -1 ? token : token.slice(0, tilde);
  const tail = tilde === -1 ? "" : token.slice(tilde);
  const colon = head.lastIndexOf(":");
  if (colon === -1) return token;
  return `${head.slice(0, colon + 1)}${newCas}${tail}`;
}

export function defaultApplyFrame(
  prev: ReadonlyMap<string, JsonObject>,
  frameText: string,
  keyField: string,
): ReadonlyMap<string, JsonObject> {
  const trimmed = frameText.trim();
  if (trimmed.startsWith("=")) return prev;
  const lines = trimmed.split("\n");
  const firstLine = lines[0] ?? "";
  if (firstLine.startsWith("?!") || firstLine.startsWith("? ")) return prev;
  if (firstLine.includes("/")) return applyBigFrame(lines, keyField);
  return applyDeltaFrame(prev, lines, keyField);
}

function hashPrefix8(bytes: Uint8Array): string {
  return encodeBase64Url(blake3Digest(bytes, 16)).slice(0, WIRE_PREFIX_CHARS);
}

function buildTrieHash(prefix: string, items: readonly TrieItem[]): string {
  if (items.length === 0) return "00000000";
  const first = items[0];
  if (items.length === 1 && first !== undefined) return first.leafHash;
  if (prefix.length >= 64) {
    return hashPrefix8(concatBytes([encodeUtf8("dyffr:merkle:v1:node:"), encodeCbor([prefix, items.map((i) => i.leafHash)])]));
  }
  const buckets: TrieItem[][] = Array.from({ length: 16 }, () => []);
  const terminal: TrieItem[] = [];
  for (const item of items) {
    if (item.hexPath.length <= prefix.length) terminal.push(item);
    else buckets[Number.parseInt(item.hexPath.charAt(prefix.length), 16)]?.push(item);
  }
  const childPairs: (readonly [number, string])[] = [];
  for (let i = 0; i < 16; i++) {
    const bucket = buckets[i] ?? [];
    if (bucket.length > 0) childPairs.push([i, buildTrieHash(`${prefix}${i.toString(16)}`, bucket)]);
  }
  const terminalHashes = terminal.map((t) => t.leafHash);
  const payload = terminalHashes.length > 0 ? [prefix, childPairs, terminalHashes] : [prefix, childPairs];
  return hashPrefix8(concatBytes([encodeUtf8("dyffr:merkle:v1:node:"), encodeCbor(payload)]));
}

export function defaultComputeAttestation(entities: readonly JsonObject[], keyField: string, protocolVer: ProtocolVersion): string {
  const verBytes = new Uint8Array(2);
  new DataView(verBytes.buffer).setUint16(0, protocolVer, false);
  const items: TrieItem[] = entities
    .map((entity) => {
      const key = String(entity[keyField] ?? "");
      const leafHash = hashPrefix8(concatBytes([encodeUtf8("dyffr:merkle:v1:leaf:"), verBytes, encodeCbor(key), encodeCbor(entity)]));
      return { key, hexPath: toHex(encodeUtf8(key)), leafHash };
    })
    .toSorted((a, b) => compareUtf8(a.key, b.key));
  return `${buildTrieHash("", items)}:${String(items.length)}`;
}
