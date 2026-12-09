import { type DiffOp, type JsonObject, type JsonValue, isJsonObject, jsonValuesEqual } from "@dyffr/contracts";

function escapePointerSegment(seg: string): string {
  return seg.replaceAll("~", "~0").replaceAll("/", "~1");
}

function stripKeyAttr(entity: JsonObject, keyField: string): JsonObject {
  const entries: [string, JsonValue][] = [];
  for (const [k, v] of Object.entries(entity)) {
    if (k !== keyField) entries.push([k, v]);
  }
  return Object.fromEntries(entries);
}

function diffChildValue(key: string, pointer: string, prevVal: JsonValue | undefined, currVal: JsonValue | undefined): readonly DiffOp[] {
  if (prevVal === undefined && currVal !== undefined) return [{ kind: "insert", key, pointer, value: currVal }];
  if (prevVal !== undefined && currVal === undefined) return [{ kind: "delete", key, pointer }];
  if (prevVal === undefined || currVal === undefined) return [];
  if (jsonValuesEqual(prevVal, currVal)) return [];
  if (isJsonObject(prevVal) && isJsonObject(currVal)) return diffJsonObject(key, pointer, prevVal, currVal);
  return [{ kind: "replace", key, pointer, prev: prevVal, next: currVal }];
}

function diffJsonObject(key: string, basePointer: string, prevObj: JsonObject, currObj: JsonObject): readonly DiffOp[] {
  const orderedKeys: string[] = [];
  for (const k of Object.keys(currObj)) orderedKeys.push(k);
  for (const k of Object.keys(prevObj)) {
    if (!Object.hasOwn(currObj, k)) orderedKeys.push(k);
  }
  const ops: DiffOp[] = [];
  for (const prop of orderedKeys) {
    const pointer = `${basePointer}/${escapePointerSegment(prop)}`;
    ops.push(...diffChildValue(key, pointer, prevObj[prop], currObj[prop]));
  }
  return ops;
}

function indexByKey(entities: readonly JsonObject[], keyField: string): ReadonlyMap<string, JsonObject> {
  const map = new Map<string, JsonObject>();
  for (const entity of entities) {
    const key = entity[keyField];
    if (typeof key === "string") map.set(key, entity);
  }
  return map;
}

function findBestCollapsePrefix(removedKeys: readonly string[], survivingKeys: readonly string[]): string | null {
  const counts = new Map<string, number>();
  for (const key of removedKeys) {
    for (let len = 2; len < key.length; len++) {
      const prefix = key.slice(0, len);
      counts.set(prefix, (counts.get(prefix) ?? 0) + 1);
    }
  }
  let bestPrefix: string | null = null;
  let bestCount = 0;
  for (const [prefix, count] of counts) {
    if (count < 16 || survivingKeys.some((k) => k.startsWith(prefix))) continue;
    if (count > bestCount || (count === bestCount && bestPrefix !== null && prefix.length > bestPrefix.length)) {
      bestPrefix = prefix;
      bestCount = count;
    }
  }
  return bestPrefix;
}

export function computeEntityDiffsCore(
  prevEntities: readonly JsonObject[],
  currEntities: readonly JsonObject[],
  keyField: string,
  _keyedMaps?: Readonly<Record<string, string>>,
): readonly DiffOp[] {
  const prevMap = indexByKey(prevEntities, keyField);
  const currMap = indexByKey(currEntities, keyField);
  const ops: DiffOp[] = [];
  for (const [key, curr] of currMap) {
    const prev = prevMap.get(key);
    if (prev === undefined) {
      ops.push({ kind: "add", key, attrs: stripKeyAttr(curr, keyField) });
      continue;
    }
    ops.push(...diffJsonObject(key, "", stripKeyAttr(prev, keyField), stripKeyAttr(curr, keyField)));
  }
  for (const key of prevMap.keys()) {
    if (!currMap.has(key)) ops.push({ kind: "remove", key });
  }
  return ops;
}

export function collapseTombstonesCore(ops: readonly DiffOp[], survivingKeys: readonly string[]): readonly DiffOp[] {
  let remainingRemoved = ops.filter((op): op is Extract<DiffOp, { readonly kind: "remove" }> => op.kind === "remove").map((op) => op.key);
  if (remainingRemoved.length < 16) return ops;
  const collapsedPrefixes: string[] = [];
  const counts = new Map<string, number>();
  while (remainingRemoved.length >= 16) {
    const prefix = findBestCollapsePrefix(remainingRemoved, survivingKeys);
    if (prefix === null) break;
    const count = remainingRemoved.filter((k) => k.startsWith(prefix)).length;
    collapsedPrefixes.push(prefix);
    counts.set(prefix, count);
    remainingRemoved = remainingRemoved.filter((k) => !k.startsWith(prefix));
  }
  if (collapsedPrefixes.length === 0) return ops;
  const emitted = new Set<string>();
  const out: DiffOp[] = [];
  for (const op of ops) {
    if (op.kind !== "remove") {
      out.push(op);
      continue;
    }
    const matched = collapsedPrefixes.find((p) => op.key.startsWith(p));
    if (matched === undefined) {
      out.push(op);
      continue;
    }
    if (!emitted.has(matched)) {
      emitted.add(matched);
      out.push({ kind: "collapse", prefix: matched, count: counts.get(matched) ?? 0 });
    }
  }
  return out;
}
