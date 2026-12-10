import type { JsonObject, JsonValue } from "./common.types";

const FORBIDDEN_KEYS: ReadonlySet<string> = new Set(["__proto__", "constructor", "prototype"]);

function rawJsonParse(text: string): JsonValue {
  return JSON.parse(text);
}

export function isForbiddenKeyCore(key: string): boolean {
  return FORBIDDEN_KEYS.has(key);
}

export function isJsonArrayCore(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}

export function isJsonObjectCore(value: JsonValue): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeJsonArray(items: readonly JsonValue[]): readonly JsonValue[] | null {
  const out: JsonValue[] = [];
  for (const item of items) {
    const clean = sanitizeJsonValueCore(item);
    if (clean === null && item !== null) return null;
    out.push(clean);
  }
  return out;
}

function sanitizeJsonObject(obj: JsonObject): JsonObject | null {
  const entries: [string, JsonValue][] = [];
  for (const [key, val] of Object.entries(obj)) {
    if (FORBIDDEN_KEYS.has(key)) return null;
    const clean = sanitizeJsonValueCore(val);
    if (clean === null && val !== null) return null;
    entries.push([key, clean]);
  }
  return Object.fromEntries(entries);
}

export function sanitizeJsonValueCore(value: JsonValue): JsonValue | null {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (isJsonArrayCore(value)) return sanitizeJsonArray(value);
  return sanitizeJsonObject(value);
}

export function parseJsonValueCore(text: string): JsonValue | null {
  try {
    return sanitizeJsonValueCore(rawJsonParse(text));
  } catch {
    return null;
  }
}

export function jsonValuesEqualCore(a: JsonValue, b: JsonValue): boolean {
  if (a === b) return true;
  if (isJsonArrayCore(a) && isJsonArrayCore(b)) {
    return a.length === b.length && a.every((item, idx) => jsonValuesEqualCore(item, b[idx] ?? null));
  }
  if (isJsonObjectCore(a) && isJsonObjectCore(b)) {
    const aKeys = Object.keys(a);
    if (aKeys.length !== Object.keys(b).length) return false;
    return aKeys.every((key) => Object.hasOwn(b, key) && jsonValuesEqualCore(a[key] ?? null, b[key] ?? null));
  }
  return false;
}
