import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createShopApp } from "../../../examples/shop/src/shop.wire";
import { createStatefulSqliteApp } from "../../../examples/stateful-sqlite/src/sqlite.wire";
import { withTempDir } from "../../../scripts/test-invariants";

describe("@dyffr/sdk + examples integration", () => {
  test("shop query -> delta -> plan -> mutate -> reconcile & sqlite OCC", async () => {
    await withTempDir(async (dir) => {
      const shopApp = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
      const r1 = await shopApp.invoke({
        command: "orders",
        args: {},
        sync: { fields: ["status", "ship", "items"], budget: 75, format: "compact" },
        traceId: "t1",
      });
      expect(r1.exitCode).toBe(0);
      const tok = r1.frame?.token ?? "";
      expect(r1.frame?.text).toContain("... 2/20 >ord-002");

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

      const sqlite = createStatefulSqliteApp();
      const sq1 = await sqlite.invoke({ command: "tasks", args: {}, sync: { format: "compact" }, traceId: "s1" });
      expect(sq1.exitCode).toBe(0);
      const sqMut = await sqlite.invoke({
        command: "completeTask",
        args: { id: "task-1" },
        sync: { ifState: sq1.frame?.token ?? undefined },
        traceId: "s2",
      });
      expect(sqMut.exitCode).toBe(0);
    });
  });
});
