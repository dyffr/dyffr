import { existsSync, readFileSync } from "node:fs";
import { type JsonObject, isJsonArray, isJsonObject, parseJsonValue } from "@dyffr/contracts";

export function parseJsonObj(text: string): JsonObject | null {
  const parsed = parseJsonValue(text);
  if (parsed === null || !isJsonObject(parsed)) return null;
  return parsed;
}

export function readJsonObjFile(filePath: string): JsonObject | null {
  if (!existsSync(filePath)) return null;
  return parseJsonObj(readFileSync(filePath, "utf8"));
}

export function jsonObj(obj: JsonObject, key: string): JsonObject | null {
  const val = obj[key];
  return val !== undefined && isJsonObject(val) ? val : null;
}

export function jsonStr(obj: JsonObject, key: string): string | null {
  const val = obj[key];
  return typeof val === "string" ? val : null;
}

export function jsonNum(obj: JsonObject, key: string): number | null {
  const val = obj[key];
  return typeof val === "number" ? val : null;
}

export function jsonBool(obj: JsonObject, key: string): boolean | null {
  const val = obj[key];
  return typeof val === "boolean" ? val : null;
}

export function jsonStrArr(obj: JsonObject, key: string): readonly string[] {
  const val = obj[key];
  if (val === undefined || !isJsonArray(val)) return [];
  const out: string[] = [];
  for (const item of val) {
    if (typeof item === "string") out.push(item);
  }
  return out;
}

export function jsonObjArr(obj: JsonObject, key: string): readonly JsonObject[] {
  const val = obj[key];
  if (val === undefined || !isJsonArray(val)) return [];
  const out: JsonObject[] = [];
  for (const item of val) {
    if (isJsonObject(item)) out.push(item);
  }
  return out;
}

export function extractFlagValue(argv: readonly string[], flag: string): string | null {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === flag) return argv[i + 1] ?? null;
    if (arg.startsWith(`${flag}=`)) return arg.slice(flag.length + 1);
  }
  return null;
}

export function hasFlag(argv: readonly string[], flag: string): boolean {
  return argv.includes(flag);
}
