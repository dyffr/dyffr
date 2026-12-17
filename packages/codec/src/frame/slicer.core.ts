import {
  type CompiledEntityPolicy,
  type EntityPriority,
  type EntityRecord,
  type EntityValue,
  type JsonObject,
  type JsonValue,
  type PriorityRankRule,
  type ViewSig,
  compareUtf8,
  isJsonObject,
  jsonValuesEqual,
  normalizeDotPath,
} from "@dyffr/contracts";
import { CodecError } from "../errors.types";
import type { OrderedItem } from "./slicer.types";

function readDotValue(obj: JsonObject, path: string): JsonValue | undefined {
  let curr: JsonValue = obj;
  for (const seg of path.split(".")) {
    if (!isJsonObject(curr)) return undefined;
    const next: JsonValue | undefined = curr[seg];
    if (next === undefined) return undefined;
    curr = next;
  }
  return curr;
}

function writeDotValue(target: Record<string, JsonValue>, path: string, value: JsonValue): void {
  const segs = path.split(".");
  let curr: Record<string, JsonValue> = target;
  for (let i = 0; i < segs.length - 1; i++) {
    const seg = segs[i];
    if (seg === undefined) continue;
    const existing = curr[seg];
    if (existing !== undefined && isJsonObject(existing)) {
      const cloned: Record<string, JsonValue> = { ...existing };
      curr[seg] = cloned;
      curr = cloned;
    } else {
      const next: Record<string, JsonValue> = {};
      curr[seg] = next;
      curr = next;
    }
  }
  const leaf = segs[segs.length - 1];
  if (leaf !== undefined) curr[leaf] = value;
}

function writeKeyField(target: Record<string, JsonValue>, baseObj: JsonObject, keyField: string): void {
  const keyVal = readDotValue(baseObj, keyField);
  if (keyVal !== undefined) writeDotValue(target, keyField, keyVal);
}

export function decodePointerToDotPathCore(pointer: string): string {
  if (!pointer.startsWith("/")) return normalizeDotPath(pointer);
  return pointer
    .slice(1)
    .split("/")
    .map((seg) => seg.replaceAll("~1", "/").replaceAll("~0", "~"))
    .join(".");
}

export function selectFieldsOnEntityCore(keyField: string, baseObj: JsonObject, fields: readonly string[] | undefined): JsonObject {
  if (fields === undefined || fields.length === 0) return baseObj;
  const out: Record<string, JsonValue> = {};
  writeKeyField(out, baseObj, keyField);
  for (const field of fields) {
    const norm = normalizeDotPath(field, true);
    const val = readDotValue(baseObj, norm);
    if (val !== undefined) writeDotValue(out, norm, val);
  }
  return out;
}

function rankFromPolicyRules(syncObj: JsonObject, rules: readonly PriorityRankRule[]): number {
  let rank = 0;
  for (const rule of rules) {
    const val = readDotValue(syncObj, rule.path);
    const mapped = typeof val === "string" ? rule.map[val] : undefined;
    rank += mapped ?? rule.defaultRank ?? 0;
  }
  return rank;
}

export function resolvePriorityCore<TEntity extends EntityRecord>(
  raw: TEntity,
  syncObj: JsonObject,
  key: string,
  priority: EntityPriority<TEntity> | undefined,
  rules: readonly PriorityRankRule[],
): number {
  if (priority !== undefined) {
    return typeof priority === "function" ? priority(raw) : (priority[key] ?? 0);
  }
  return rules.length > 0 ? rankFromPolicyRules(syncObj, rules) : 0;
}

export function sortOrderedItemsCore<TEntity extends EntityRecord>(
  items: readonly OrderedItem<TEntity>[],
): readonly OrderedItem<TEntity>[] {
  const sorted = items.toSorted((a, b) =>
    a.priority !== b.priority ? a.priority - b.priority : compareUtf8(a.key.normalize("NFC"), b.key.normalize("NFC")),
  );
  const seenNfc = new Set<string>();
  for (const item of sorted) {
    const nfc = item.key.normalize("NFC");
    if (seenNfc.has(nfc)) {
      throw new CodecError("INVALID_CBOR", `NFC-equivalent duplicate entity key "${item.key}"`);
    }
    seenNfc.add(nfc);
  }
  return sorted;
}

export function sliceAfterKeyCore<TEntity extends EntityRecord>(
  sorted: readonly OrderedItem<TEntity>[],
  afterKey: string | undefined,
): readonly OrderedItem<TEntity>[] {
  if (afterKey === undefined) return sorted;
  const exactIdx = sorted.findIndex((item) => item.key === afterKey);
  if (exactIdx !== -1) return sorted.slice(exactIdx + 1);
  return sorted.filter((item) => compareUtf8(item.key, afterKey) > 0);
}

export function sliceToCutKeyCore<TEntity extends EntityRecord>(
  afterSliced: readonly OrderedItem<TEntity>[],
  cutKey: string | undefined,
): readonly OrderedItem<TEntity>[] {
  if (cutKey === undefined) return afterSliced;
  const cutIdx = afterSliced.findIndex((item) => item.key === cutKey);
  if (cutIdx !== -1) return afterSliced.slice(0, cutIdx + 1);
  return afterSliced.filter((item) => compareUtf8(item.key, cutKey) <= 0);
}

export function extractEntityKeyCore<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, entity: TEntity): string {
  const segments = policy.keyField.split(".");
  let curr: EntityValue = entity[segments[0] ?? ""];
  for (const seg of segments.slice(1)) {
    if (curr === undefined || !isJsonObject(curr)) {
      throw new CodecError("INVALID_ENTITY_KEY", `Entity missing primary key "${policy.keyField}"`);
    }
    curr = curr[seg];
  }
  const keyVal = curr;
  if (typeof keyVal !== "string" || keyVal.length === 0) {
    throw new CodecError("INVALID_ENTITY_KEY", `Entity missing primary key "${policy.keyField}"`);
  }
  return keyVal;
}

export function checkWindowMembershipCore<TEntity extends EntityRecord>(
  sorted: readonly OrderedItem<TEntity>[],
  viewSig: ViewSig | null,
  targetKey: string,
): "in" | "hidden" | "missing_bound" {
  const afterIdx = viewSig?.afterKey !== undefined ? sorted.findIndex((item) => item.key === viewSig.afterKey) : -2;
  if (afterIdx === -1) return "missing_bound";
  const cutIdx = viewSig?.cutKey !== undefined ? sorted.findIndex((item) => item.key === viewSig.cutKey) : -2;
  if (cutIdx === -1) return "missing_bound";
  const targetIdx = sorted.findIndex((item) => item.key === targetKey);
  if (targetIdx === -1) return "hidden";
  if (afterIdx >= 0 && targetIdx <= afterIdx) return "hidden";
  if (cutIdx >= 0 && targetIdx > cutIdx) return "hidden";
  return "in";
}

export function slicesEqualCore(a: readonly JsonObject[], b: readonly JsonObject[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const left = a[i];
    const right = b[i];
    if (left === undefined || right === undefined || !jsonValuesEqual(left, right)) return false;
  }
  return true;
}
