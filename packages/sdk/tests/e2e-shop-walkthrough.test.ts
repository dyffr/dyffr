import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createShopApp } from "../../../examples/shop/src/shop.wire";
import { withTempDir } from "../../../scripts/test-invariants";
import { shopClient } from "./fixtures";

function spamId(i: number): string {
  return `spam-${String(i).padStart(2, "0")}`;
}

describe("shop walkthrough turns 1-2", () => {
  test("[E2E-SHOP-001] Turn 1 pipe framing budgets and Turn 2 spam purge poll", async () => {
    await withTempDir(async (dir) => {
      const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
      const { readOrders, fullToken, updateOrder } = shopClient(app);
      const t1 = await readOrders({ fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "shop-t1a");
      expect(t1.exitCode).toBe(0);
      expect(t1.frame?.text).toContain("... 2/20 >ord-002");
      const t1big = await readOrders({ fields: ["status", "ship", "items"], budget: 10, format: "compact" }, "shop-t1b");
      expect(t1big.frame?.text).toContain("!big ord-001");
      const t1table = await readOrders({ format: "compact" }, "shop-t1c");
      expect(t1table.frame?.text).toContain("ord-001");
      expect(t1table.frame?.text.includes("tok_alice_live")).toBe(false);
      const windowedTok = t1.frame?.token ?? "";
      for (let i = 1; i <= 16; i++) {
        const fresh = await fullToken(`shop-purge-tok-${i}`);
        const purge = await updateOrder(
          { id: spamId(i), status: "canceled" },
          { ifState: fresh, opId: `op-purge-${i}` },
          `shop-purge-${i}`,
        );
        expect(purge.exitCode).toBe(0);
      }
      const poll = await readOrders(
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
      const { readOrders, fullToken, updateOrder } = shopClient(app);
      const tokF = await fullToken("shop-t3-base");
      const bump = await updateOrder({ id: "ord-001" }, { ifState: tokF, opId: "op-t3" }, "shop-t3-bump");
      expect(bump.exitCode).toBe(0);
      const fast = await readOrders({ since: tokF, format: "compact" }, "shop-t3-poll");
      expect(fast.exitCode).toBe(0);
      expect(fast.frame?.text.startsWith("=")).toBe(true);
      const tokPlan = await fullToken("shop-t4-plan-tok");
      const plan = await updateOrder(
        { id: "ord-001", addSku: "sku-7", qty: 1, city: "Boston" },
        { ifState: tokPlan, plan: true, format: "compact" },
        "shop-t4-plan",
      );
      expect(plan.exitCode).toBe(0);
      expect(plan.frame?.text).toContain("precond=ok");
      expect(plan.frame?.text).toContain("sku-7");
      const winTok =
        (await readOrders({ fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "shop-t4-win")).frame?.token ?? "";
      const hidden = await updateOrder({ id: "ord-003", status: "canceled" }, { ifState: winTok, opId: "op-t4-hidden" }, "shop-t4-hidden");
      expect(hidden.exitCode).toBe(4);
      expect(hidden.error?.code).toBe("HIDDEN_TARGET");
      const tokA = await fullToken("shop-t4-tokA");
      const commit = await updateOrder({ id: "ord-002", status: "packed" }, { ifState: tokA, opId: "op-t4a" }, "shop-t4-commit");
      expect(commit.exitCode).toBe(0);
      const diverged = await updateOrder({ id: "ord-001", status: "shipped" }, { ifState: tokA, opId: "op-t4b" }, "shop-t4-stale");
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
      const { readOrders, fullToken, updateOrder } = shopClient(app);
      const tok = await fullToken("shop-t5-base");
      const first = await updateOrder(
        { id: "ord-001", addSku: "sku-7", qty: 1, city: "Boston" },
        { ifState: tok, opId: "op-12" },
        "shop-t5-first",
      );
      expect(first.exitCode).toBe(0);
      expect(first.frame?.text).toContain("sku-7");
      const replay = await updateOrder(
        { id: "ord-001", addSku: "sku-7", qty: 1, city: "Boston" },
        { ifState: tok, opId: "op-12" },
        "shop-t5-retry",
      );
      expect(replay.exitCode).toBe(0);
      expect(replay.frame?.text).toBe(first.frame?.text);
      const after = await readOrders({ fields: ["items"], format: "compact" }, "shop-t5-after");
      expect(after.frame?.text).toContain("sku-7");
      expect(after.frame?.text.includes("sku-7 qty=2")).toBe(false);
    });
  });
});

describe("shop walkthrough turn 6", () => {
  test("[MERKLE-003] repair emits scoped subtree without full-slice anchor and stale have re-heals", async () => {
    await withTempDir(async (dir) => {
      const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
      const { readOrders, fullToken, updateOrder } = shopClient(app);
      const tok = await fullToken("shop-t6-base");
      const repair = await readOrders({ since: tok, repair: "ord-001", format: "compact" }, "shop-t6-repair");
      expect(repair.exitCode).toBe(0);
      expect(repair.frame?.text.startsWith("@")).toBe(true);
      const entityLines = (repair.frame?.text ?? "")
        .split("\n")
        .slice(1)
        .filter((l) => l.length > 0 && !l.startsWith("..."));
      expect(entityLines.length > 0 && entityLines.every((l) => l.includes("ord-001"))).toBe(true);
      expect(repair.frame?.text.includes("ord-002")).toBe(false);
      expect(repair.frame?.text.includes("spam-01")).toBe(false);
      const envelope = await readOrders({ format: "json" }, "shop-t6-json");
      expect(envelope.exitCode).toBe(0);
      expect((envelope.frame?.json ?? "").includes("ord-001")).toBe(true);
      expect((await updateOrder({ id: "ord-002", status: "packed" }, { ifState: tok, opId: "op-t6" }, "shop-t6-bump")).exitCode).toBe(0);
      const healed = await readOrders({ since: tok, have: "dead0000:0", format: "compact" }, "shop-t6-have");
      expect(healed.exitCode).toBe(0);
      expect(healed.frame?.kind).toBe("snapshot");
      expect(healed.frame?.text).toContain("ord-002");
      expect(healed.frame?.text).toContain('status="packed"');
      const reHeal = await readOrders({ since: repair.frame?.token ?? "", have: "dead0000:0", format: "compact" }, "shop-t6-reheal");
      expect(reHeal.exitCode === 0 && reHeal.frame?.kind === "snapshot").toBe(true);
      expect((await readOrders({ format: "compact" }, "shop-t6-census")).frame?.text).toContain("20");
    });
  });

  test("[E2E-SHOP-001] Turn 6 have mismatch forces snapshot self-heal over the shop wire", async () => {
    await withTempDir(async (dir) => {
      const app = createShopApp({ cacheDir: join(dir, "cache2"), stateDir: join(dir, "state2") });
      const { readOrders, fullToken, updateOrder } = shopClient(app);
      const tok = await fullToken("shop-t6b-base");
      expect((await updateOrder({ id: "ord-003", status: "packed" }, { ifState: tok, opId: "op-t6b" }, "shop-t6b-bump")).exitCode).toBe(0);
      const healed = await readOrders({ since: tok, have: "dead0000:0", format: "compact" }, "shop-t6b-heal");
      expect(healed.exitCode).toBe(0);
      expect(healed.frame?.text.startsWith("@")).toBe(true);
      expect(healed.frame?.text).not.toBe("=");
      expect(healed.frame?.text).toContain("ord-003");
    });
  });

  test("[VSIG-012] bare-delta scope stripping cannot launder vip-filtered token onto std target", async () => {
    await withTempDir(async (dir) => {
      const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
      const vipRead = await app.invoke({ command: "orders", args: { tier: "vip" }, sync: { format: "compact" }, traceId: "vip-read" });
      expect(vipRead.exitCode).toBe(0);
      const vipTok = vipRead.frame?.token ?? "";
      const bare = vipTok.includes("/") ? vipTok.slice(vipTok.indexOf("/") + 1) : vipTok;
      expect(
        (await shopClient(app).updateOrder({ id: "ord-002", status: "shipped" }, { ifState: bare, opId: "op-launder-1" }, "launder-warm"))
          .exitCode,
      ).toBe(4);
      const coldApp = createShopApp({ cacheDir: join(dir, "cold-cache"), stateDir: join(dir, "cold-state") });
      expect(
        (
          await shopClient(coldApp).updateOrder(
            { id: "ord-002", status: "shipped" },
            { ifState: bare, opId: "op-launder-2" },
            "launder-cold",
          )
        ).exitCode,
      ).toBe(4);
    });
  });

  test("[VSIG-013] forged or stripped ViewSig trailers fail closed on cache hit and miss", async () => {
    await withTempDir(async (dir) => {
      const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
      const { readOrders, updateOrder } = shopClient(app);
      const win = await readOrders({ fields: ["status", "ship"], budget: 30, format: "compact" }, "fv-win");
      expect(win.exitCode).toBe(0);
      expect(win.frame?.text).not.toContain("spam-16");
      const winPrefix = (win.frame?.token ?? "").split("~")[0] ?? "";
      const v1 = await updateOrder(
        { id: "spam-16", status: "shipped" },
        { ifState: `${winPrefix}~fwAA,cspam-16`, opId: "op-fv-1" },
        "fv-1",
      );
      expect(v1.exitCode).toBe(4);
      expect(["HIDDEN_TARGET", "FIELD_MASKED", "CAS_CONFLICT", "INVALID_VIEWSIG"]).toContain(v1.error?.code ?? "");

      const coldApp = createShopApp({ cacheDir: join(dir, "cold-cache"), stateDir: join(dir, "cold-state") });
      const v2 = await shopClient(coldApp).updateOrder(
        { id: "spam-16", status: "shipped" },
        { ifState: `${winPrefix}~fwAA,cspam-16`, opId: "op-fv-2" },
        "fv-2",
      );
      expect(v2.exitCode).toBe(4);
      expect(["HIDDEN_TARGET", "FIELD_MASKED", "CAS_CONFLICT", "INVALID_VIEWSIG"]).toContain(v2.error?.code ?? "");

      const masked = await readOrders({ fields: ["status"], budget: 75, format: "compact" }, "fv-mask");
      expect(masked.exitCode).toBe(0);
      expect(masked.frame?.text).not.toContain("items=");
      const maskPrefix = (masked.frame?.token ?? "").split("~")[0] ?? "";
      const v3 = await updateOrder({ id: "ord-001", addSku: "sku-7", qty: 1 }, { ifState: `${maskPrefix}~fkAA`, opId: "op-fv-3" }, "fv-3");
      expect(v3.exitCode).toBe(4);
      expect(["HIDDEN_TARGET", "FIELD_MASKED", "CAS_CONFLICT", "INVALID_VIEWSIG"]).toContain(v3.error?.code ?? "");
      const v4 = await updateOrder({ id: "spam-16", status: "canceled" }, { ifState: maskPrefix, opId: "op-fv-4" }, "fv-4");
      expect(v4.exitCode).toBe(4);
      expect(["HIDDEN_TARGET", "FIELD_MASKED", "CAS_CONFLICT", "INVALID_VIEWSIG"]).toContain(v4.error?.code ?? "");

      const p2 = await readOrders({ fields: ["status"], after: "ord-004", budget: 30, format: "compact" }, "fv-p2");
      const p2Fields = (p2.frame?.token ?? "").split("~")[1]?.split(",")[0] ?? "fgAA";
      const v5 = await updateOrder(
        { id: "ord-002", status: "packed" },
        { ifState: `${(p2.frame?.token ?? "").split("~")[0]}~${p2Fields},aord-001`, opId: "op-fv-5" },
        "fv-5",
      );
      expect(v5.exitCode).toBe(4);

      const after = JSON.parse((await readOrders({ format: "json" }, "fv-after")).frame?.json ?? "{}") as {
        entities?: readonly { id: string; status: string; items?: Record<string, unknown> }[];
      };
      expect(after.entities?.find((e) => e.id === "spam-16")?.status).toBe("pending");
      expect(Object.hasOwn(after.entities?.find((e) => e.id === "ord-001")?.items ?? {}, "sku-7")).toBe(false);
      expect(after.entities?.find((e) => e.id === "ord-002")?.status).toBe("pending");
    });
  });
});
