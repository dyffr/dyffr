import { describe, expect, it } from "bun:test";
import { createHmac } from "node:crypto";
import {
  type CryptoProvider,
  type EntityRecord,
  type JsonObject,
  type JsonSchemaObject,
  type StandardSchemaLike,
  ViewSigError,
  encodeBase64Url,
  encodeUtf8,
  isJsonObject,
} from "@dyffr/contracts";
import { assertVisible, parseToken } from "@dyffr/viewsig";
import { assertDomainErrorCode, assertIdempotent, assertNoSecretLeak } from "../../../scripts/test-invariants";
import {
  bindEntityPolicy,
  classifyPath,
  createCodec,
  createJsonSchema,
  createMemoryBaselineRing,
  exportPolicyIr,
  extractJsonSchema,
  importPolicyIr,
  projectCas,
  projectPred,
  projectRender,
  projectSync,
  validateWithSchema,
} from "../src/index";

function createTestCrypto(secretKeyBytes: Uint8Array): CryptoProvider {
  return {
    hmac: (value: string, fieldPath = ""): string => {
      const domainInput = encodeUtf8(`dyffr:v1:${fieldPath}\0${value}`);
      const full = new Uint8Array(createHmac("sha256", secretKeyBytes).update(domainInput).digest());
      return `hmac:${encodeBase64Url(full.subarray(0, 16))}`;
    },
    versionId: (value: string): string => {
      const full = new Uint8Array(
        createHmac("sha256", secretKeyBytes)
          .update(encodeUtf8(`dyffr:ver:v1\0${value}`))
          .digest(),
      );
      return `ver:${encodeBase64Url(full.subarray(0, 16))}`;
    },
  };
}

describe("CODEC-SCHEMA-AND-PROJECTIONS", () => {
  it("[CODEC-001] sparse policy defaults unlisted fields to semantic with wildcard support and zero heuristics", async () => {
    const known = ["id", "createdAt", "updatedTime", "etaMin", "cardToken", "reqId", "status", "items"];
    const policy = bindEntityPolicy(
      "order",
      {
        key: "id",
        volatile: ["etaMin", "items.*.reservedAt"],
        secret: ["cardToken"],
        noise: ["reqId"],
      },
      known,
    );
    expect(classifyPath(policy, "id")).toBe("key");
    expect(classifyPath(policy, "createdAt")).toBe("semantic");
    expect(classifyPath(policy, "updatedTime")).toBe("semantic");
    expect(classifyPath(policy, "status")).toBe("semantic");
    expect(classifyPath(policy, "etaMin")).toBe("volatile");
    expect(classifyPath(policy, "cardToken")).toBe("secret");
    expect(classifyPath(policy, "reqId")).toBe("noise");
    expect(classifyPath(policy, "items.sku-7.reservedAt")).toBe("volatile");
    expect(classifyPath(policy, "items.sku-7.qty")).toBe("semantic");
    const ir = exportPolicyIr(policy);
    const roundTripped = exportPolicyIr(importPolicyIr(ir));
    expect(roundTripped).toStrictEqual(ir);
    expect(importPolicyIr(ir).keyField).toBe("id");
    expect(importPolicyIr(ir).name).toBe("order");

    await assertDomainErrorCode(() => {
      bindEntityPolicy("bad", { key: "id", volatile: ["/items/0"] }, known);
    }, "INVALID_POLICY");
    await assertDomainErrorCode(() => {
      bindEntityPolicy("bad2", { key: "" }, known);
    }, "INVALID_POLICY");
  });

  it("[CODEC-002] pi_sync, pi_pred, pi_cas, and pi_render isolate volatile, writableVolatile, secret, and noise", () => {
    const crypto = createTestCrypto(encodeUtf8("0123456789abcdef0123456789abcdef"));
    const policy = bindEntityPolicy(
      "order",
      {
        key: "id",
        identity: ["tenantId"],
        volatile: ["etaMin", "note"],
        writableVolatile: ["note"],
        secret: ["cardToken"],
        noise: ["reqId"],
      },
      ["id", "tenantId", "status", "etaMin", "note", "cardToken", "reqId"],
    );
    const entity: EntityRecord = {
      id: "ord-001",
      tenantId: "t-9",
      status: "pending",
      etaMin: 25,
      note: "door",
      cardToken: "tok_secret_123",
      reqId: "req-abc",
    };

    const syncObj = projectSync(policy, entity, crypto);
    expect(syncObj["etaMin"]).toBeUndefined();
    expect(syncObj["note"]).toBeUndefined();
    expect(syncObj["reqId"]).toBeUndefined();
    expect(syncObj["status"]).toBe("pending");
    expect(String(syncObj["cardToken"]).startsWith("hmac:")).toBe(true);

    const predObj = projectPred(policy, entity, crypto);
    expect(predObj["etaMin"]).toBe(25);
    expect(predObj["note"]).toBe("door");
    expect(predObj["reqId"]).toBeUndefined();
    expect(predObj["cardToken"]).toBe(syncObj["cardToken"]);

    const casObj = projectCas(policy, entity, crypto);
    expect(casObj["note"]).toBe("door");
    expect(casObj["etaMin"]).toBeUndefined();
    expect(casObj["reqId"]).toBeUndefined();
    assertNoSecretLeak(casObj, "tok_secret_123");

    const renderObj = projectRender(policy, entity);
    expect(renderObj["etaMin"]).toBe(25);
    expect(renderObj["note"]).toBe("door");
    expect(renderObj["reqId"]).toBe("req-abc");
    expect(renderObj["cardToken"]).not.toBe("tok_secret_123");
    expect(String(renderObj["cardToken"]).startsWith("hmac:")).toBe(false);
    assertNoSecretLeak(renderObj, "tok_secret_123");
  });

  it("[CODEC-003] secret fields produce domain-separated HMAC-SHA256 digests and never leak plaintext", async () => {
    const crypto = createTestCrypto(encodeUtf8("abcdef0123456789abcdef0123456789"));
    const policy = bindEntityPolicy(
      "wallet",
      {
        key: "id",
        secret: ["cardToken", "backupCardToken"],
      },
      ["id", "cardToken", "backupCardToken", "status"],
    );
    const entity: EntityRecord = {
      id: "w-1",
      status: "active",
      cardToken: "tok_secret_123",
      backupCardToken: "tok_secret_123",
    };
    const synced = await assertIdempotent((input: EntityRecord) => projectSync(policy, input, crypto), entity);
    expect(String(synced["cardToken"])).toMatch(/^hmac:[A-Za-z0-9_-]{22}$/);
    expect(String(synced["backupCardToken"])).toMatch(/^hmac:[A-Za-z0-9_-]{22}$/);
    expect(synced["cardToken"]).not.toBe(synced["backupCardToken"]);

    const ring = createMemoryBaselineRing({ maxEntriesPerScope: 4 });
    const codec = createCodec(policy, { crypto, protocolVer: 1 });
    const state = codec.hashState(1, [entity]);
    const frame = codec.frame({
      scope: "scope12345678901234567",
      prev: null,
      curr: { state, cas: "v1", entities: [entity] },
      view: {},
    });
    ring.put(1, "scope12345678901234567", state, frame.sliceEntities);
    const sliced = codec.slice({ entities: [entity], viewSig: null });
    assertNoSecretLeak(state, "tok_secret_123");
    assertNoSecretLeak(frame.text, "tok_secret_123");
    assertNoSecretLeak(frame.json, "tok_secret_123");
    assertNoSecretLeak(sliced, "tok_secret_123");
    const cached = ring.get(1, "scope12345678901234567", state);
    expect(cached).not.toBeNull();
    if (cached !== null) assertNoSecretLeak(JSON.stringify(cached), "tok_secret_123");
  });

  it("[CODEC-004] Standard Schema v1 and JsonSchemaObject normalize to JSON Schema Draft 2020-12", async () => {
    const schemaDef: JsonSchemaObject = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        status: { type: "string", enum: ["pending", "shipped"] },
        limit: { type: "integer" },
        tag: { type: "string" },
        meta: {
          type: "object",
          properties: { priority: { type: "integer" } },
          required: ["priority"],
          additionalProperties: false,
        },
      },
      required: ["status"],
      additionalProperties: false,
    };

    const stdFixture: StandardSchemaLike<JsonObject> = {
      "~standard": {
        version: 1,
        vendor: "standard-fixture",
        validate: (value) => {
          if (!isJsonObject(value) || typeof value["status"] !== "string") {
            return { issues: [{ message: "status required", path: ["status"] }] };
          }
          return { value };
        },
        jsonSchema: {
          input: ({ target }) => {
            expect(target).toBe("draft-2020-12");
            return schemaDef;
          },
        },
      },
    };

    const extracted = extractJsonSchema(stdFixture);
    expect(extracted.type).toBe("object");
    expect(extracted.required).toStrictEqual(["status"]);
    expect(extracted.properties["status"]?.enum).toStrictEqual(["pending", "shipped"]);
    expect(extracted.properties["meta"]?.properties?.["priority"]?.type).toBe("integer");

    const okRes = await validateWithSchema(stdFixture, { status: "pending", meta: { priority: 1 } });
    expect(okRes.issues).toBeUndefined();
    const badRes = await validateWithSchema(stdFixture, { limit: 10 });
    expect(badRes.issues !== undefined && badRes.issues.length > 0).toBe(true);

    const wrapped = createJsonSchema(schemaDef);
    expect(extractJsonSchema(wrapped).properties["limit"]?.type).toBe("integer");
    const wrappedOk = await validateWithSchema(wrapped, { status: "shipped" });
    expect(wrappedOk.issues).toBeUndefined();
    const wrappedBad = await validateWithSchema(wrapped, { status: "invalid-enum" });
    expect(wrappedBad.issues !== undefined && wrappedBad.issues.length > 0).toBe(true);
  });

  it("[CODEC-024] normalizes spec-conformant StandardSchemaLike without optional jsonSchema hook", async () => {
    const specOnlyFilters: StandardSchemaLike<JsonObject> = {
      "~standard": {
        version: 1,
        vendor: "spec-only-fixture",
        validate: (value) => (isJsonObject(value) ? { value } : { issues: [{ message: "expected object" }] }),
      },
    };
    const extracted = extractJsonSchema(specOnlyFilters);
    expect(extracted.type).toBe("object");
    const res = await validateWithSchema(specOnlyFilters, { status: "open" });
    expect(res.issues).toBeUndefined();
  });

  it("[VSIG-015] bindEntityPolicy preserves config knownPaths for closed-schema pure-core assertVisible", async () => {
    const known = ["cardToken", "customer", "etaMin", "id", "items", "reqId", "status", "tier", "updatedAt"];
    const configWithKnownPaths = JSON.parse(
      JSON.stringify({
        key: "id",
        identity: ["customer", "tier"],
        volatile: ["etaMin", "updatedAt"],
        secret: ["cardToken"],
        noise: ["reqId"],
        keyedMaps: { items: "sku" },
        knownPaths: known,
      }),
    ) as Parameters<typeof bindEntityPolicy>[1];
    const policy = bindEntityPolicy("Order", configWithKnownPaths);
    const ir = exportPolicyIr(policy);
    expect(ir.isClosedSchema).toBe(true);
    expect(ir.knownPaths.length).toBeGreaterThan(0);

    const crypto = createTestCrypto(encodeUtf8("0123456789abcdef0123456789abcdef"));
    const codec = createCodec(policy, { crypto, protocolVer: 1 });
    const e1: EntityRecord = {
      id: "o1",
      customer: "alice",
      tier: "vip",
      status: "pending",
      etaMin: 25,
      updatedAt: 111,
      cardToken: "t1",
      reqId: "r1",
      items: { "sku-9": { qty: 1 } },
    };
    const snap = codec.frame({
      scope: "scope12345678901234567",
      prev: null,
      curr: { state: codec.hashState(1, [e1]), cas: "v1", entities: [e1] },
      view: { fields: ["status"] },
    });
    const tok = parseToken(snap.token ?? "");
    expect(tok.viewSig?.fieldsTag?.startsWith("f")).toBe(true);
    expect(() => assertVisible(policy, tok.viewSig, { targetKey: "o1", requiredFields: ["status"], inWindow: () => true })).not.toThrow();
    const err = await assertDomainErrorCode(() => {
      assertVisible(policy, tok.viewSig, { targetKey: "o1", requiredFields: ["customer"], inWindow: () => true });
    }, "FIELD_MASKED");
    expect(err).toBeInstanceOf(ViewSigError);
  });
});
