import {
  type JsonObject,
  type JsonSchemaObject,
  type JsonSchemaProperty,
  type JsonValue,
  type SchemaSource,
  type StandardSchemaIssue,
  type StandardSchemaLike,
  type StandardSchemaResult,
  isForbiddenKey,
  isJsonArray,
  isJsonObject,
  jsonValuesEqual,
} from "@dyffr/contracts";
import { CodecError } from "../errors.types";

const JSON_SCHEMA_2020_12 = "https://json-schema.org/draft/2020-12/schema";

function parseAdditionalPropertiesSpec(raw: JsonValue | undefined): boolean | JsonSchemaProperty | undefined {
  if (typeof raw === "boolean") return raw;
  if (raw !== undefined && isJsonObject(raw)) return parseJsonPropertySpec(raw);
  return undefined;
}

function parseJsonPropertySpec(raw: JsonObject): JsonSchemaProperty {
  const typeVal = raw["type"];
  const enumVal = raw["enum"];
  const descVal = raw["description"];
  const itemsVal = raw["items"];
  const propsVal = raw["properties"];
  const reqVal = raw["required"];
  return {
    type: typeof typeVal === "string" ? typeVal : undefined,
    enum: enumVal !== undefined && isJsonArray(enumVal) ? enumVal : undefined,
    description: typeof descVal === "string" ? descVal : undefined,
    items: itemsVal !== undefined && isJsonObject(itemsVal) ? parseJsonPropertySpec(itemsVal) : undefined,
    properties: propsVal !== undefined && isJsonObject(propsVal) ? parsePropertiesMap(propsVal) : undefined,
    required: reqVal !== undefined && isJsonArray(reqVal) ? reqVal.filter((r): r is string => typeof r === "string") : undefined,
    additionalProperties: parseAdditionalPropertiesSpec(raw["additionalProperties"]),
  };
}

function parsePropertiesMap(raw: JsonObject): Readonly<Record<string, JsonSchemaProperty>> {
  const entries: [string, JsonSchemaProperty][] = [];
  for (const [key, val] of Object.entries(raw)) {
    if (isJsonObject(val)) entries.push([key, parseJsonPropertySpec(val)]);
  }
  return Object.fromEntries(entries);
}

function isJsonShapedRecord(rawObj: object): rawObj is Record<string, JsonValue> {
  for (const key of Object.keys(rawObj)) {
    if (isForbiddenKey(key)) return false;
  }
  return true;
}

function sanitizeSchemaRecord(record: Record<string, JsonValue>): JsonObject | undefined {
  const entries: [string, JsonValue][] = [];
  for (const [k, v] of Object.entries(record)) {
    if (typeof v === "undefined" || typeof v === "function" || typeof v === "symbol" || isForbiddenKey(k)) continue;
    const conv = sanitizeSchemaValue(v);
    if (conv === undefined) return undefined;
    entries.push([k, conv]);
  }
  return Object.fromEntries(entries);
}

function sanitizeSchemaValue(val: JsonValue): JsonValue | undefined {
  if (val === null || typeof val === "string" || typeof val === "boolean") return val;
  if (typeof val === "number") return Number.isFinite(val) ? val : undefined;
  if (isJsonArray(val)) {
    const arr: JsonValue[] = [];
    for (const item of val) {
      const conv = sanitizeSchemaValue(item);
      if (conv === undefined) return undefined;
      arr.push(conv);
    }
    return arr;
  }
  if (typeof val === "object") return sanitizeSchemaRecord(val);
  return undefined;
}

function parseRawSchemaObject(rawObj: object): JsonSchemaObject {
  const parsed = isJsonShapedRecord(rawObj) ? sanitizeSchemaRecord(rawObj) : undefined;
  if (parsed === undefined || !isJsonObject(parsed) || parsed["type"] !== "object") {
    throw new CodecError("INVALID_POLICY", "Schema must compile to a JSON Schema object");
  }
  const propsVal = parsed["properties"];
  if (propsVal === undefined || !isJsonObject(propsVal)) {
    throw new CodecError("INVALID_POLICY", "Schema must compile to a JSON Schema object");
  }
  const reqVal = parsed["required"];
  const addProps = parsed["additionalProperties"];
  return {
    $schema: typeof parsed["$schema"] === "string" ? parsed["$schema"] : JSON_SCHEMA_2020_12,
    type: "object",
    properties: parsePropertiesMap(propsVal),
    required: reqVal !== undefined && isJsonArray(reqVal) ? reqVal.filter((r): r is string => typeof r === "string") : undefined,
    additionalProperties: typeof addProps === "boolean" ? addProps : undefined,
  };
}

function checkPrimitiveType(expected: string, value: JsonValue): boolean {
  switch (expected) {
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    case "array":
      return isJsonArray(value);
    case "object":
      return isJsonObject(value);
    default:
      return true;
  }
}

function validatePropertyValue(spec: JsonSchemaProperty, value: JsonValue, path: string): readonly StandardSchemaIssue[] {
  if (spec.type !== undefined && !checkPrimitiveType(spec.type, value)) {
    return [{ message: `Expected ${spec.type}`, path: [path] }];
  }
  if (spec.enum !== undefined && !spec.enum.some((opt) => jsonValuesEqual(opt, value))) {
    return [{ message: "Value not in enum", path: [path] }];
  }
  if (spec.items !== undefined && isJsonArray(value)) {
    const itemIssues: StandardSchemaIssue[] = [];
    for (let i = 0; i < value.length; i++) {
      const elem = value[i];
      if (elem !== undefined) itemIssues.push(...validatePropertyValue(spec.items, elem, `${path}[${String(i)}]`));
    }
    return itemIssues;
  }
  if (spec.properties !== undefined && isJsonObject(value)) {
    return validateObjectProperties(
      {
        type: "object",
        properties: spec.properties,
        required: spec.required,
        additionalProperties: typeof spec.additionalProperties === "boolean" ? spec.additionalProperties : undefined,
      },
      value,
    );
  }
  return [];
}

function validateObjectProperties(schema: JsonSchemaObject, input: JsonValue): readonly StandardSchemaIssue[] {
  if (!isJsonObject(input)) return [{ message: "Expected object input" }];
  const issues: StandardSchemaIssue[] = [];
  for (const req of schema.required ?? []) {
    if (!Object.hasOwn(input, req)) issues.push({ message: `Missing required property "${req}"`, path: [req] });
  }
  for (const [key, val] of Object.entries(input)) {
    const propSpec = schema.properties[key];
    if (propSpec === undefined) {
      if (schema.additionalProperties === false) issues.push({ message: `Unknown property "${key}"`, path: [key] });
      continue;
    }
    issues.push(...validatePropertyValue(propSpec, val, key));
  }
  return issues;
}

export function extractJsonSchemaCore<TOutput>(schema: SchemaSource<TOutput>): JsonSchemaObject {
  if ("~standard" in schema) {
    const hooks = schema["~standard"].jsonSchema;
    if (hooks !== undefined) return parseRawSchemaObject(hooks.input({ target: "draft-2020-12" }));
    if (schema.jsonSchema !== undefined) return parseRawSchemaObject(schema.jsonSchema);
    return { $schema: JSON_SCHEMA_2020_12, type: "object", properties: {}, additionalProperties: true };
  }
  return parseRawSchemaObject(schema);
}

export async function validateWithSchemaCore<TOutput>(
  schema: SchemaSource<TOutput>,
  input: JsonValue,
): Promise<StandardSchemaResult<TOutput>> {
  if ("~standard" in schema) return await schema["~standard"].validate(input);
  const issues = validateObjectProperties(schema, input);
  if (issues.length > 0) return { issues };
  if (!isJsonObject(input)) return { issues: [{ message: "Expected object input" }] };
  return schema.decode(input);
}

export function createJsonSchemaCore(schema: JsonSchemaObject): StandardSchemaLike<JsonObject> {
  const normalized: JsonSchemaObject = { ...schema, $schema: schema.$schema ?? JSON_SCHEMA_2020_12 };
  return {
    jsonSchema: normalized,
    "~standard": {
      version: 1,
      vendor: "dyffr",
      validate: (value: JsonValue): StandardSchemaResult<JsonObject> => {
        const issues = validateObjectProperties(normalized, value);
        if (issues.length > 0) return { issues };
        return isJsonObject(value) ? { value } : { issues: [{ message: "Expected object input" }] };
      },
      jsonSchema: {
        input: () => normalized,
      },
    },
  };
}
