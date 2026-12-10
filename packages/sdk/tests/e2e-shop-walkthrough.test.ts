import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { TransportInvocationResult } from "@dyffr/contracts";
import { createShopApp } from "../../../examples/shop/src/shop.wire";
import { withTempDir } from "../../../scripts/test-invariants";

type Sync = TransportInvocationResult extends never ? never : Record<string, unknown>;

function spamId(i: number): string {
  return `spam-${String(i).padStart(2, "0")}`;
}

async function readOrders(app: ReturnType<typeof createShopApp>, sync: Sync, traceId: string): Promise<TransportInvocationResult> {
  return app.invoke({ command: "orders", args: {}, sync, traceId });
}

async function fullToken(app: ReturnType<typeof createShopApp>, traceId: string): Promise<string> {
  const res = await readOrders(app, { format: "compact" }, traceId);
  return res.frame?.token ?? "";
}

async function updateOrder(
  app: ReturnType<typeof createShopApp>,
  args: Record<string, unknown>,
  sync: Sync,
  traceId: string,
): Promise<TransportInvocationResult> {
  return app.invoke({ command: "updateOrder", args, sync, traceId });
}

describe("shop walkthrough turns 1-2", () => {
  test("[E2E-SHOP-001] Turn 1 pipe framing budgets and Turn 2 spam purge poll", async () => {
    await withTempDir(async (dir) => {
      const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
      const t1 = await readOrders(app, { fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "shop-t1a");
      expect(t1.exitCode).toBe(0);
      expect(t1.frame?.text).toContain("... 2/20 >ord-002");
      const t1big = await readOrders(app, { fields: ["status", "ship", "items"], budget: 10, format: "compact" }, "shop-t1b");
      expect(t1big.frame?.text).toContain("!big ord-001");
      const t1table = await readOrders(app, { format: "compact" }, "shop-t1c");
      expect(t1table.frame?.text).toContain("ord-001");
      expect(t1table.frame?.text.includes("tok_alice_live")).toBe(false);
      const windowedTok = t1.frame?.token ?? "";
      for (let i = 1; i <= 16; i++) {
        const fresh = await fullToken(app, `shop-purge-tok-${i}`);
        const purge = await updateOrder(
          app,
          { id: spamId(i), status: "canceled" },
          { ifState: fresh, opId: `op-purge-${i}` },
          `shop-purge-${i}`,
        );
        expect(purge.exitCode).toBe(0);
      }
      const poll = await readOrders(
        app,
        { since: windowedTok, fields: ["status", "ship", "items", "etaMin"], format: "compact" },
        "shop-t2-poll",
      );
      expect(poll.exitCode).toBe(0);
      expect(poll.frame?.text).not.toBe("=");
      expect(poll.frame?.text).toContain("spam-01");
      expect(poll.frame?.text).toContain('status="canceled"');
      expect(poll.frame?.text).toContain("ord-004");
    });
  });
});

describe("shop walkthrough turns 3-4", () => {
  test("[E2E-SHOP-001] volatile bump fast frame, plan mode, hidden target, and CAS divergence", async () => {
    await withTempDir(async (dir) => {
      const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
      const tokF = await fullToken(app, "shop-t3-base");
      const bump = await updateOrder(app, { id: "ord-001" }, { ifState: tokF, opId: "op-t3" }, "shop-t3-bump");
      expect(bump.exitCode).toBe(0);
      const fast = await readOrders(app, { since: tokF, format: "compact" }, "shop-t3-poll");
      expect(fast.exitCode).toBe(0);
      expect(fast.frame?.text.startsWith("=")).toBe(true);
      const tokPlan = await fullToken(app, "shop-t4-plan-tok");
      const plan = await updateOrder(
        app,
        { id: "ord-001", addSku: "sku-7", qty: 1, city: "Boston" },
        { ifState: tokPlan, plan: true, format: "compact" },
        "shop-t4-plan",
      );
      expect(plan.exitCode).toBe(0);
      expect(plan.frame?.text).toContain("precond=ok");
      expect(plan.frame?.text).toContain("sku-7");
      const winTok =
        (await readOrders(app, { fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "shop-t4-win")).frame?.token ?? "";
      const hidden = await updateOrder(
        app,
        { id: "ord-003", status: "canceled" },
        { ifState: winTok, opId: "op-t4-hidden" },
        "shop-t4-hidden",
      );
      expect(hidden.exitCode).toBe(4);
      expect(hidden.error?.code).toBe("HIDDEN_TARGET");
      const tokA = await fullToken(app, "shop-t4-tokA");
      const commit = await updateOrder(app, { id: "ord-002", status: "packed" }, { ifState: tokA, opId: "op-t4a" }, "shop-t4-commit");
      expect(commit.exitCode).toBe(0);
      const diverged = await updateOrder(app, { id: "ord-001", status: "shipped" }, { ifState: tokA, opId: "op-t4b" }, "shop-t4-stale");
      expect(diverged.exitCode).toBe(4);
      expect(diverged.error?.code).toBe("CAS_CONFLICT");
      expect(diverged.frame?.text.startsWith("@")).toBe(true);
      expect(diverged.frame?.text).toContain("ord-002");
    });
  });
});

describe("shop walkthrough turn 5", () => {
  test("[E2E-SHOP-001] identical op-id retry reconciles with zero duplicate sku", async () => {
    await withTempDir(async (dir) => {
      const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
      const tok = await fullToken(app, "shop-t5-base");
      const first = await updateOrder(
        app,
        { id: "ord-001", addSku: "sku-7", qty: 1, city: "Boston" },
        { ifState: tok, opId: "op-12" },
        "shop-t5-first",
      );
      expect(first.exitCode).toBe(0);
      expect(first.frame?.text).toContain("sku-7");
      const replay = await updateOrder(
        app,
        { id: "ord-001", addSku: "sku-7", qty: 1, city: "Boston" },
        { ifState: tok, opId: "op-12" },
        "shop-t5-retry",
      );
      expect(replay.exitCode).toBe(0);
      expect(replay.frame?.text).toBe(first.frame?.text);
      const after = await readOrders(app, { fields: ["items"], format: "compact" }, "shop-t5-after");
      expect(after.frame?.text).toContain("sku-7");
      expect(after.frame?.text.includes("sku-7 qty=2")).toBe(false);
    });
  });
});

describe("shop walkthrough turn 6", () => {
  test("[MERKLE-003] repair emits scoped subtree without full-slice anchor and stale have re-heals", async () => {
    await withTempDir(async (dir) => {
      const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
      const tok = await fullToken(app, "shop-t6-base");
      const repair = await readOrders(app, { since: tok, repair: "ord-001", format: "compact" }, "shop-t6-repair");
      expect(repair.exitCode).toBe(0);
      expect(repair.frame?.text.startsWith("@")).toBe(true);
      const repairLines = (repair.frame?.text ?? "").split("\n");
      const entityLines = repairLines.slice(1).filter((l) => l.length > 0 && !l.startsWith("..."));
      expect(entityLines.length).toBeGreaterThan(0);
      expect(entityLines.every((l) => l.includes("ord-001"))).toBe(true);
      expect(repair.frame?.text.includes("ord-002")).toBe(false);
      expect(repair.frame?.text.includes("spam-01")).toBe(false);
      const envelope = await readOrders(app, { format: "json" }, "shop-t6-json");
      expect(envelope.exitCode).toBe(0);
      expect((envelope.frame?.json ?? "").includes("ord-001")).toBe(true);
      const bump = await updateOrder(app, { id: "ord-002", status: "packed" }, { ifState: tok, opId: "op-t6" }, "shop-t6-bump");
      expect(bump.exitCode).toBe(0);
      const healed = await readOrders(app, { since: tok, have: "dead0000:0", format: "compact" }, "shop-t6-have");
      expect(healed.exitCode).toBe(0);
      expect(healed.frame?.kind).toBe("snapshot");
      expect(healed.frame?.text).toContain("ord-002");
      expect(healed.frame?.text).toContain('status="packed"');
      const repairTok = repair.frame?.token ?? "";
      const reHeal = await readOrders(app, { since: repairTok, have: "dead0000:0", format: "compact" }, "shop-t6-reheal");
      expect(reHeal.exitCode).toBe(0);
      expect(reHeal.frame?.kind).toBe("snapshot");
      const census = await readOrders(app, { format: "compact" }, "shop-t6-census");
      expect(census.frame?.text).toContain("20");
    });
  });

  test("[E2E-SHOP-001] Turn 6 have mismatch forces snapshot self-heal over the shop wire", async () => {
    await withTempDir(async (dir) => {
      const app = createShopApp({ cacheDir: join(dir, "cache2"), stateDir: join(dir, "state2") });
      const tok = await fullToken(app, "shop-t6b-base");
      const bump = await updateOrder(app, { id: "ord-003", status: "packed" }, { ifState: tok, opId: "op-t6b" }, "shop-t6b-bump");
      expect(bump.exitCode).toBe(0);
      const healed = await readOrders(app, { since: tok, have: "dead0000:0", format: "compact" }, "shop-t6b-heal");
      expect(healed.exitCode).toBe(0);
      expect(healed.frame?.text.startsWith("@")).toBe(true);
      expect(healed.frame?.text).not.toBe("=");
      expect(healed.frame?.text).toContain("ord-003");
    });
  });
});
