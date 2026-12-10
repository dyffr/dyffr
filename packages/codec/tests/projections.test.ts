import { describe, expect, test } from "bun:test";
import type { CryptoProvider } from "@dyffr/contracts";
import { assertDomainErrorCode } from "../../../scripts/test-invariants";
import { bindEntityPolicy, projectCas, projectPred, projectRender, projectSync } from "../src/index";

const policy = bindEntityPolicy(
  "Order",
  { key: "id", identity: ["tier"], volatile: ["etaMin"], secret: ["cardToken"], noise: ["reqId"], keyedMaps: { items: "sku" } },
  ["id", "tier", "status", "items", "etaMin", "cardToken", "reqId"],
);
const crypto: CryptoProvider = { hmac: (v: string) => `hmac:${v}` };

const entity = {
  id: "ord-1",
  tier: "vip",
  status: "pending",
  items: { s1: { sku: "s1", qty: 1 } },
  etaMin: 30,
  cardToken: "raw-secret",
  reqId: "r-1",
};

describe("@dyffr/codec projections", () => {
  test("projects CAS views excluding volatile and noise fields", () => {
    const cas = projectCas(policy, entity, crypto, false);
    expect(cas["cardToken"]).toBe("hmac:raw-secret");
    expect(cas["items"]).toStrictEqual({ s1: { qty: 1 } });
    expect(projectCas(policy, entity, crypto, true)).toStrictEqual(cas);
  });

  test("projects predicate views with volatile values included", () => {
    const pred = projectPred(policy, entity, crypto);
    expect(pred["etaMin"]).toBe(30);
    expect(pred["cardToken"]).toBe("hmac:raw-secret");
  });

  test("renders with secret redaction and syncs with HMAC projection", () => {
    const render = projectRender(policy, entity);
    expect(render["cardToken"]).toBe("[REDACTED]");
    expect(render["etaMin"]).toBe(30);
    const sync = projectSync(policy, entity, crypto);
    expect(sync["cardToken"]).toBe("hmac:raw-secret");
    expect(projectSync(policy, entity, crypto, true)).toStrictEqual(sync);
  });

  test("rejects entities without the primary key", async () => {
    await assertDomainErrorCode(() => {
      projectSync(policy, { tier: "vip" }, crypto);
    }, "INVALID_ENTITY_KEY");
    await assertDomainErrorCode(() => {
      projectCas(policy, { tier: "vip" }, crypto);
    }, "INVALID_ENTITY_KEY");
    await assertDomainErrorCode(() => {
      projectPred(policy, { tier: "vip" }, crypto);
    }, "INVALID_ENTITY_KEY");
  });

  test("rejects invalid policy configurations", async () => {
    await assertDomainErrorCode(() => {
      bindEntityPolicy("", { key: "id" }, ["id"]);
    }, "INVALID_POLICY");
    await assertDomainErrorCode(() => {
      bindEntityPolicy("X", { key: "" }, ["id"]);
    }, "INVALID_POLICY");
    await assertDomainErrorCode(() => {
      bindEntityPolicy("X", { key: "id", volatile: ["id"] }, ["id"]);
    }, "INVALID_POLICY");
    await assertDomainErrorCode(() => {
      bindEntityPolicy("X", { key: "id", secret: ["id"] }, ["id"]);
    }, "INVALID_POLICY");
  });

  test("keeps writable volatile fields in CAS mode and drops non-writable ones", () => {
    const wvPolicy = bindEntityPolicy("Order", { key: "id", volatile: ["etaMin"], writableVolatile: ["etaMin"] }, ["id", "etaMin"]);
    expect(projectCas(wvPolicy, { id: "ord-9", etaMin: 12 }, crypto)).toStrictEqual({ id: "ord-9", etaMin: 12 });
    expect(projectCas(policy, entity, crypto)["etaMin"]).toBeUndefined();
  });

  test("validates keyed map collections and projects scalar map values", async () => {
    await assertDomainErrorCode(() => {
      projectSync(policy, { ...entity, items: [{ qty: 1 }] }, crypto);
    }, "INVALID_ENTITY_KEY");
    await assertDomainErrorCode(() => {
      projectSync(policy, { ...entity, items: [42] }, crypto);
    }, "INVALID_ENTITY_KEY");
    const scalars = projectSync(policy, { ...entity, items: { s1: "plain" } }, crypto);
    expect(scalars["items"]).toStrictEqual({ s1: "plain" });
  });

  test("projects plain arrays element-wise and HMACs secret arrays whole", () => {
    const arrPolicy = bindEntityPolicy("Tagged", { key: "id", secret: ["secrets"] }, ["id", "tags", "secrets"]);
    const arrSync = projectSync(arrPolicy, { id: "t1", tags: ["a", "b"], secrets: [] }, crypto);
    expect(arrSync["tags"]).toStrictEqual(["a", "b"]);
    const nestedSync = projectSync(arrPolicy, { id: "t1", tags: [["x"], ["y"]], secrets: [] }, crypto);
    expect(nestedSync["tags"]).toStrictEqual([["x"], ["y"]]);
    const secretSync = projectSync(arrPolicy, { id: "t1", tags: [], secrets: ["s1", "s2"] }, crypto);
    expect(secretSync["secrets"]).toBe('hmac:["s1","s2"]');
  });

  test("supports dotted primary keys with nested traversal", async () => {
    const dotPolicy = bindEntityPolicy("Nested", { key: "meta.id", secret: ["meta.token"] }, ["meta"]);
    const dotSync = projectSync(dotPolicy, { meta: { id: "n1", token: "z" } }, crypto);
    expect(dotSync).toStrictEqual({ meta: { id: "n1", token: "hmac:z" } });
    await assertDomainErrorCode(() => {
      projectSync(dotPolicy, { meta: "scalar" }, crypto);
    }, "INVALID_ENTITY_KEY");
  });
});
