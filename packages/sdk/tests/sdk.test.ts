import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { TransportInvocationResult } from "@dyffr/contracts";
import { createShopApp } from "../../../examples/shop/src/shop.wire";
import { createStatefulSqliteApp } from "../../../examples/stateful-sqlite/src/sqlite.wire";
import { assertMetamorphic, withTempDir } from "../../../scripts/test-invariants";

describe("@dyffr/sdk + examples integration", () => {
  test("[AXIOM-001] [AXIOM-002] enforces presentation/plan orthogonality, cross-instance statelessness, and WAL idempotency + CAS conflict", async () => {
    await withTempDir(async (dir) => {
      const storeOpts = { cacheDir: join(dir, "cache"), stateDir: join(dir, "state") };
      const shopApp = createShopApp(storeOpts);
      await assertMetamorphic(
        { fields: ["status", "ship", "items"], budget: 75 },
        (b) => ({ ...b, fields: ["status"], budget: 20 }),
        (res: TransportInvocationResult) => (res.frame?.token ?? "").split(":")[0] ?? "",
        (sync) => shopApp.invoke({ command: "orders", args: {}, sync: { ...sync, format: "compact" }, traceId: "ortho" }),
      );

      const r1 = await shopApp.invoke({
        command: "orders",
        args: {},
        sync: { fields: ["status", "ship", "items"], budget: 75, format: "compact" },
        traceId: "t1",
      });
      expect(r1.exitCode).toBe(0);
      const tok = r1.frame?.token ?? "";
      expect(r1.frame?.text).toContain("... 2/20 >ord-002");

      const coldInstance = createShopApp(storeOpts);
      const unchanged = await coldInstance.invoke({
        command: "orders",
        args: {},
        sync: { since: tok, fields: ["status", "ship", "items"], budget: 75, format: "compact" },
        traceId: "t1b",
      });
      expect(unchanged.exitCode).toBe(0);
      expect(unchanged.frame?.text).toBe("=");

      const plan = await shopApp.invoke({
        command: "updateOrder",
        args: { id: "ord-001", addSku: "sku-7", qty: 1, city: "Boston" },
        sync: { ifState: tok, plan: true },
        traceId: "t2",
      });
      expect(plan.exitCode).toBe(0);
      expect(plan.frame?.text).toContain("? plan precond=ok");
      expect(plan.frame?.text).toContain("+/items/sku-7");

      const hidden = await shopApp.invoke({
        command: "updateOrder",
        args: { id: "ord-003", status: "canceled" },
        sync: { ifState: tok, opId: "op-h" },
        traceId: "t3",
      });
      expect(hidden.exitCode).toBe(4);
      expect(hidden.error?.code).toBe("HIDDEN_TARGET");

      const mut = await shopApp.invoke({
        command: "updateOrder",
        args: { id: "ord-001", status: "packed" },
        sync: { ifState: tok, opId: "op-real-1" },
        traceId: "t4",
      });
      expect(mut.exitCode).toBe(0);
      expect(mut.frame?.kind).toBe("delta");
      expect(mut.frame?.text).toContain('~ ord-001 /status: "pending"→"packed"');
      expect(mut.frame?.text).not.toContain("+ ord-001");
      expect(mut.frame?.text).not.toContain("ord-002");
      const replay = await coldInstance.invoke({
        command: "updateOrder",
        args: { id: "ord-001", status: "packed" },
        sync: { ifState: tok, opId: "op-real-1" },
        traceId: "t5",
      });
      expect(replay.exitCode).toBe(0);
      expect(replay.frame?.text).toBe(mut.frame?.text);

      const conflict = await shopApp.invoke({
        command: "updateOrder",
        args: { id: "ord-001", status: "shipped" },
        sync: { ifState: tok, opId: "op-stale-2" },
        traceId: "t6",
      });
      expect(conflict.exitCode).toBe(4);
      expect(conflict.error?.code).toBe("CAS_CONFLICT");
      expect(conflict.frame?.text).toContain("@");
    });
  });

  test("[E2E-SQLITE-001] enforces sqlite OCC stale-token conflict without polyfills", async () => {
    const sqlite = createStatefulSqliteApp();
    const sq1 = await sqlite.invoke({ command: "tasks", args: {}, sync: { format: "compact" }, traceId: "s1" });
    expect(sq1.exitCode).toBe(0);
    const staleTok = sq1.frame?.token ?? "";
    const sqMut = await sqlite.invoke({
      command: "completeTask",
      args: { id: "task-1" },
      sync: { ifState: staleTok },
      traceId: "s2",
    });
    expect(sqMut.exitCode).toBe(0);
    const sqConflict = await sqlite.invoke({
      command: "completeTask",
      args: { id: "task-1" },
      sync: { ifState: staleTok },
      traceId: "s3",
    });
    expect(sqConflict.exitCode).toBe(4);
  });
});
