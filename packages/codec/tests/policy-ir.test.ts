import { describe, expect, test } from "bun:test";
import { type EntityPolicyIr, PROTOCOL_VERSION } from "@dyffr/contracts";
import { assertDomainErrorCode } from "../../../scripts/test-invariants";
import { bindEntityPolicy, classifyPath, exportPolicyIr, importPolicyIr } from "../src/index";
import { matchesFieldPattern, pathTouchesVolatile } from "../src/schema/policy.wire";

const baseConfig = {
  key: "id",
  identity: ["tier"],
  volatile: ["etaMin"],
  secret: ["cardToken"],
  noise: ["reqId"],
  keyedMaps: { items: "sku" },
} as const;

describe("@dyffr/codec policy IR round-trip and validation", () => {
  test("exports and re-imports a policy IR losslessly", () => {
    const policy = bindEntityPolicy("Order", baseConfig, ["id", "tier", "status", "items", "etaMin", "cardToken", "reqId"]);
    const ir = exportPolicyIr(policy);
    expect(ir.version).toBe(1);
    expect(ir.name).toBe("Order");
    expect(ir.key).toBe("id");
    expect([...ir.secret]).toStrictEqual(["cardToken"]);
    expect([...ir.volatile]).toStrictEqual(["etaMin"]);
    expect(ir.keyedMaps).toStrictEqual({ items: "sku" });
    expect(ir.isClosedSchema).toBe(true);
    const reimported = importPolicyIr(ir);
    const irAgain = exportPolicyIr(reimported);
    expect(irAgain).toStrictEqual(ir);
    expect(classifyPath(policy, "items.0.qty").length).toBeGreaterThan(0);
  });

  test("rejects malformed policy IR arrays and metadata", async () => {
    const policy = bindEntityPolicy("Order", baseConfig, ["id", "tier", "etaMin", "cardToken", "reqId"]);
    const ir = exportPolicyIr(policy);
    const corrupt = (patch: Record<string, unknown>): EntityPolicyIr => ({ ...ir, ...patch }) as EntityPolicyIr;
    await assertDomainErrorCode(() => {
      importPolicyIr(corrupt({ identity: [42] }));
    }, "INVALID_POLICY");
    await assertDomainErrorCode(() => {
      importPolicyIr(corrupt({ isClosedSchema: "yes" }));
    }, "INVALID_POLICY");
    await assertDomainErrorCode(() => {
      importPolicyIr(corrupt({ keyedMaps: null }));
    }, "INVALID_POLICY");
    await assertDomainErrorCode(() => {
      importPolicyIr(corrupt({ priorityRanks: [{ path: "", map: { a: 1 } }] }));
    }, "INVALID_POLICY");
    await assertDomainErrorCode(() => {
      importPolicyIr(corrupt({ priorityRanks: [{ path: "tier", map: { vip: "high" } }] }));
    }, "INVALID_POLICY");
    await assertDomainErrorCode(() => {
      importPolicyIr(corrupt({ version: PROTOCOL_VERSION + 1 }));
    }, "INVALID_POLICY");
    await assertDomainErrorCode(() => {
      importPolicyIr(corrupt({ keyedMaps: { items: 7 } }));
    }, "INVALID_POLICY");
  });

  test("matches wildcard field patterns and flags volatile wildcard descendants", () => {
    expect(matchesFieldPattern("ship.*", "ship.box")).toBe(true);
    expect(matchesFieldPattern("ship.*", "ship.box.code")).toBe(false);
    expect(matchesFieldPattern("a.b", "a.b")).toBe(true);
    expect(matchesFieldPattern("a.b", "a.c")).toBe(false);
    const wildPolicy = bindEntityPolicy("Ship", { key: "id", volatile: ["ship.*.code", "extra.deep"] });
    expect(pathTouchesVolatile(wildPolicy, "ship")).toBe(true);
    expect(pathTouchesVolatile(wildPolicy, "ship.box")).toBe(true);
    expect(pathTouchesVolatile(wildPolicy, "extra")).toBe(true);
    expect(pathTouchesVolatile(wildPolicy, "unrelated")).toBe(false);
    expect(pathTouchesVolatile(wildPolicy, "dock")).toBe(false);
  });
});
