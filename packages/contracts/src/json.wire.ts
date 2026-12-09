import type { JsonObject, JsonValue } from "./common.types";
import { isJsonArrayCore, isJsonObjectCore, jsonValuesEqualCore, parseJsonValueCore, sanitizeJsonValueCore } from "./json.core";

export function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
  return isJsonArrayCore(value);
}

export function isJsonObject(value: JsonValue): value is JsonObject {
  return isJsonObjectCore(value);
}

export function sanitizeJsonValue(value: JsonValue): JsonValue | null {
  return sanitizeJsonValueCore(value);
}

export function parseJsonValue(text: string): JsonValue | null {
  return parseJsonValueCore(text);
}

export function jsonValuesEqual(a: JsonValue, b: JsonValue): boolean {
  return jsonValuesEqualCore(a, b);
}
