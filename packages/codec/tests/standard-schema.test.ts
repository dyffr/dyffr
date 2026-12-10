import { describe, expect, test } from "bun:test";
import type { JsonObject, JsonSchemaObject, JsonValue, SchemaSource, StandardSchemaResult } from "@dyffr/contracts";
import { assertDomainErrorCode } from "../../../scripts/test-invariants";
import { createJsonSchema, extractJsonSchema, validateWithSchema } from "../src/index";

const DEFAULT_SCHEMA_URL = "https://json-schema.org/draft/2020-12/schema";

function asSource(value: object): SchemaSource<JsonObject> {
  return value as SchemaSource<JsonObject>;
}

function decodePassthrough(value: JsonObject): StandardSchemaResult<JsonObject> {
  return { value };
}

function validatePassthrough(value: JsonValue): StandardSchemaResult<JsonObject> {
  return { value: value as JsonObject };
}

function buildSpec(): JsonSchemaObject {
  return {
    type: "object",
    properties: {
      id: { type: "string", description: "primary key" },
      qty: { type: "integer" },
      price: { type: "number" },
      flag: { type: "boolean" },
      nickname: { type: "null" },
      payload: { type: "object" },
      tags: { type: "array", items: { type: "string" } },
      ship: { type: "object", properties: { city: { type: "string" } }, required: ["city"], additionalProperties: true },
      tier: { type: "string", enum: ["vip", "std"] },
      kind: { type: "mystery" },
    },
    required: ["id", "qty", "price", "flag", "nickname", "payload", "tags", "ship", "tier", "kind"],
    additionalProperties: false,
    $schema: DEFAULT_SCHEMA_URL,
  };
}

describe("@dyffr/codec standard schema validation", () => {
  test("reports typed issues for every primitive mismatch, enum, items, nested, and unknown property", async () => {
    const source = { ...buildSpec(), decode: decodePassthrough };
    const bad = {
      id: 5,
      qty: 1.5,
      price: "9",
      flag: 1,
      nickname: false,
      payload: [],
      tags: [7],
      ship: {},
      tier: "gold",
      kind: "anything",
      extra: true,
    };
    const result = await validateWithSchema(source, bad);
    expect(result.issues).toStrictEqual([
      { message: "Expected string", path: ["id"] },
      { message: "Expected integer", path: ["qty"] },
      { message: "Expected number", path: ["price"] },
      { message: "Expected boolean", path: ["flag"] },
      { message: "Expected null", path: ["nickname"] },
      { message: "Expected object", path: ["payload"] },
      { message: "Expected string", path: ["tags[0]"] },
      { message: 'Missing required property "city"', path: ["city"] },
      { message: "Value not in enum", path: ["tier"] },
      { message: 'Unknown property "extra"', path: ["extra"] },
    ]);

    const arrayMismatch = await validateWithSchema(source, { ...bad, tags: "nope" });
    expect(arrayMismatch.issues).toContainEqual({ message: "Expected array", path: ["tags"] });
    expect(arrayMismatch.issues).not.toContainEqual({ message: "Expected string", path: ["tags[0]"] });
  });

  test("decodes valid input and extracts a normalized JSON schema", async () => {
    const source = { ...buildSpec(), decode: decodePassthrough };
    const valid = {
      id: "k1",
      qty: 2,
      price: 9.5,
      flag: true,
      nickname: null,
      payload: { any: "thing" },
      tags: ["a", "b"],
      ship: { city: "NYC", note: "kept-by-open-nested-schema" },
      tier: "vip",
      kind: "anything",
    };
    const result = await validateWithSchema(source, valid);
    expect(result).toStrictEqual({ value: valid });

    const extracted = extractJsonSchema(source);
    expect(extracted.type).toBe("object");
    expect(extracted.$schema).toBe(DEFAULT_SCHEMA_URL);
    expect(extracted.additionalProperties).toBe(false);
    expect(extracted.required).toStrictEqual(["id", "qty", "price", "flag", "nickname", "payload", "tags", "ship", "tier", "kind"]);
    const idSpec = extracted.properties["id"];
    expect(idSpec?.type).toBe("string");
    expect(idSpec?.description).toBe("primary key");
    expect(extracted.properties["tags"]?.items?.type).toBe("string");
    expect(extracted.properties["ship"]?.properties?.["city"]?.type).toBe("string");
    expect(extracted.properties["ship"]?.required).toStrictEqual(["city"]);
    expect(extracted.properties["ship"]?.additionalProperties).toBe(true);
  });

  test("compiles a JSON schema into a standard schema with hooks and default $schema", () => {
    const compiled = createJsonSchema({ type: "object", properties: { id: { type: "string" } }, required: ["id"] });
    expect(compiled["~standard"].validate({ id: "a" })).toStrictEqual({ value: { id: "a" } });
    expect(compiled["~standard"].validate({ id: 1 })).toStrictEqual({ issues: [{ message: "Expected string", path: ["id"] }] });
    expect(compiled["~standard"].validate([1])).toStrictEqual({ issues: [{ message: "Expected object input" }] });

    const reExtracted = extractJsonSchema(compiled);
    expect(reExtracted.$schema).toBe(DEFAULT_SCHEMA_URL);
    expect(reExtracted.properties["id"]?.type).toBe("string");

    const custom = createJsonSchema({
      $schema: "https://example.com/custom-schema",
      type: "object",
      properties: {},
    });
    expect(extractJsonSchema(custom).$schema).toBe("https://example.com/custom-schema");
  });

  test("reads jsonSchema from standard-schema sources and rejects sources without one", async () => {
    const withTopLevel: SchemaSource<JsonObject> = {
      jsonSchema: { type: "object", properties: { id: { type: "string" } } },
      "~standard": { version: 1, vendor: "t", validate: validatePassthrough },
    };
    expect(extractJsonSchema(withTopLevel).properties["id"]?.type).toBe("string");

    const hooksOnly = createJsonSchema({ type: "object", properties: { id: { type: "string" } } });
    expect(extractJsonSchema(hooksOnly).type).toBe("object");

    const bare: SchemaSource<JsonObject> = {
      "~standard": { version: 1, vendor: "t", validate: validatePassthrough },
    };
    const noSchemaErr = await assertDomainErrorCode(() => {
      extractJsonSchema(bare);
    }, "INVALID_POLICY");
    expect(noSchemaErr.message).toBe("Standard schema does not provide jsonSchema");
  });

  test("rejects schemas that do not compile to a JSON Schema object", async () => {
    const badValueErr = await assertDomainErrorCode(() => {
      extractJsonSchema(asSource({ type: "object", properties: { a: { type: "string" } }, extra: 1n }));
    }, "INVALID_POLICY");
    expect(badValueErr.message).toBe("Schema must compile to a JSON Schema object");

    const wrongTypeErr = await assertDomainErrorCode(() => {
      extractJsonSchema(asSource({ type: "string" }));
    }, "INVALID_POLICY");
    expect(wrongTypeErr.message).toBe("Schema must compile to a JSON Schema object");

    const missingPropsErr = await assertDomainErrorCode(() => {
      extractJsonSchema(asSource({ type: "object" }));
    }, "INVALID_POLICY");
    expect(missingPropsErr.message).toBe("Schema must compile to a JSON Schema object");
  });
});
