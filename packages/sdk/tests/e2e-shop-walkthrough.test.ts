import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { JsonObject, TransportInvocationResult } from "@dyffr/contracts";
import { parseToken } from "@dyffr/viewsig";
import { createShopApp } from "../../../examples/shop/src/shop.wire";
import { createStoreApi } from "../../../examples/shop/src/store-api.core";
import { assertMetamorphic, withEnv, withTempDir } from "../../../scripts/test-invariants";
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

  test("[CODEC-014] [MERKLE-004] [MERKLE-005] shop windowed CAS rotation, unchanged-CAS --have heal, and cold --repair", async () => {
    await withTempDir(async (dir) => {
      const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
      const { readOrders, fullToken, updateOrder } = shopClient(app);
      for (const fields of [
        ["status", "ship", "items"],
        ["status", "ship", "items", "etaMin"],
      ] as const) {
        const full = await fullToken(`shop-extra-full-${fields.length}`);
        const win = await readOrders({ fields: [...fields], budget: 75, format: "compact" }, `shop-win-0-${fields.length}`);
        const winTok = win.frame?.token ?? "";
        expect(
          (await updateOrder({ id: "ord-004" }, { ifState: full, opId: `op-win-noop-${fields.length}` }, `shop-win-noop-${fields.length}`))
            .exitCode,
        ).toBe(0);
        const winPoll = await readOrders(
          { since: winTok, fields: [...fields], budget: 75, format: "compact" },
          `shop-win-poll-${fields.length}`,
        );
        expect(winPoll.exitCode).toBe(0);
        expect(winPoll.frame?.text).toMatch(/^=:v\d+$/);
        expect(winPoll.frame?.text).not.toMatch(/^< /m);
      }

      const steadyTok = await fullToken("shop-steady-base");
      for (const badHave of ["dead0000:0", "deadbeef:20", "00000000:1"] as const) {
        const healed = await readOrders({ since: steadyTok, have: badHave, format: "compact" }, `heal-${badHave}`);
        expect(healed.frame?.kind).toBe("snapshot");
        expect(healed.frame?.text).toContain("+ ord-001");
      }

      const coldApp = createShopApp({ cacheDir: join(dir, "rep-cache"), stateDir: join(dir, "rep-state") });
      const rep = await shopClient(coldApp).readOrders({ repair: "ord-001", fields: ["status"], format: "compact" }, "rep-cold");
      expect(rep.exitCode).toBe(0);
      const afterRep = await shopClient(coldApp).readOrders(
        { since: rep.frame?.token ?? "", fields: ["status"], format: "compact" },
        "rep-since",
      );
      expect(afterRep.frame?.text).not.toBe("=");
      expect(afterRep.frame?.text).toContain("ord-002");
    });
  });

  test("[WAL-004] [WAL-005] shop rejects arg/target op-id mismatch and enforces concurrent CAS exclusion", async () => {
    await withTempDir(async (dir) => {
      const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
      const { fullToken, updateOrder } = shopClient(app);
      const tok = await fullToken("wal-shop-base");
      expect((await updateOrder({ id: "ord-002", city: "Boston" }, { ifState: tok, opId: "op-fp-1" }, "fp-1")).exitCode).toBe(0);
      const diffArg = await updateOrder({ id: "ord-002", city: "Austin" }, { ifState: tok, opId: "op-fp-1" }, "fp-2");
      expect(diffArg.exitCode === 1 && diffArg.error?.code === "OP_ID_CONFLICT").toBe(true);
      const diffTarget = await updateOrder({ id: "ord-004", city: "Boston" }, { ifState: tok, opId: "op-fp-1" }, "fp-3");
      expect(diffTarget.exitCode === 1 && diffTarget.error?.code === "OP_ID_CONFLICT").toBe(true);

      const raceTok = await fullToken("wal-shop-race");
      const [rA, rB] = await Promise.all([
        updateOrder({ id: "ord-002", status: "packed" }, { ifState: raceTok, opId: "op-race-a" }, "race-a"),
        updateOrder({ id: "ord-002", status: "shipped" }, { ifState: raceTok, opId: "op-race-b" }, "race-b"),
      ]);
      expect([rA.exitCode, rB.exitCode].sort((a, b) => a - b)).toStrictEqual([0, 4]);
    });
  });

  test("[WAL-006] dropped response after commit yields AMBIGUOUS_COMMIT with no token and reconciles on retry", async () => {
    await withTempDir(async (dir) => {
      const dbDir = join(dir, "qa-db");
      await withEnv({ DYFFR_QA_DB: dbDir, DYFFR_QA_FAULT: "drop_after_commit" }, async () => {
        const faultApp = createShopApp({ cacheDir: join(dir, "fault-cache"), stateDir: join(dir, "fault-state") });
        const unsat = await shopClient(faultApp).updateOrder(
          { id: "ord-001", status: "packed" },
          { opId: "op-t5b-unsat", until: "etaMin <= 15", timeoutMs: 30 },
          "shop-t5b-unsat",
        );
        expect(unsat.exitCode === 5 && unsat.outcome === "GATE_TIMEOUT" && unsat.frame?.token !== null).toBe(true);
        const dropped = await shopClient(faultApp).updateOrder(
          { id: "ord-001", status: "packed" },
          { opId: "op-drop-1", until: "etaMin <= 99", timeoutMs: 30 },
          "shop-drop-1",
        );
        expect(
          dropped.exitCode === 6 &&
            dropped.outcome === "AMBIGUOUS_COMMIT" &&
            dropped.frame?.text === "?! op-drop-1" &&
            dropped.frame?.token === null,
        ).toBe(true);
      });
      await withEnv({ DYFFR_QA_DB: dbDir, DYFFR_QA_FAULT: undefined }, async () => {
        const healedApp = createShopApp({ cacheDir: join(dir, "heal-cache"), stateDir: join(dir, "heal-state") });
        const reconciled = await shopClient(healedApp).updateOrder(
          { id: "ord-001", status: "packed" },
          { opId: "op-drop-1" },
          "shop-drop-retry",
        );
        expect(reconciled.exitCode === 0 && (reconciled.frame?.text ?? "").includes("packed")).toBe(true);
      });
    });
  });

  test("[VSIG-014] budget pagination exposes a stable cutKey and resumes without overlap", async () => {
    await withTempDir(async (dir) => {
      const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
      const { readOrders } = shopClient(app);
      const page1 = await readOrders({ budget: 2, format: "compact" }, "shop-page-1");
      expect(page1.exitCode).toBe(0);
      const cutKey = parseToken(page1.frame?.token ?? "").viewSig?.cutKey;
      expect(cutKey ?? "").toMatch(/^(ord|spam)-/);
      const page2 = await readOrders({ after: cutKey, budget: 2, format: "compact" }, "shop-page-2");
      expect(page2.exitCode).toBe(0);
      expect(page2.frame?.text).toContain("ord-002");
      expect(page2.frame?.text.includes("ord-001 cardToken")).toBe(false);
    });
  });

  test("[AXIOM-001] [AXIOM-002] enforces presentation/plan orthogonality and cross-instance cold WAL replay", async () => {
    await withTempDir(async (dir) => {
      const storeOpts = { cacheDir: join(dir, "cache"), stateDir: join(dir, "state") };
      const c = shopClient(createShopApp(storeOpts));
      await assertMetamorphic(
        { fields: ["status", "ship", "items"], budget: 75 },
        (b) => ({ ...b, fields: ["status"], budget: 20 }),
        (res: TransportInvocationResult) => (res.frame?.token ?? "").split(":")[0] ?? "",
        (sync) => c.readOrders({ ...sync, format: "compact" }, "ortho"),
      );
      const tok = (await c.readOrders({ fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "t1")).frame?.token ?? "";
      const cold = shopClient(createShopApp(storeOpts));
      expect(
        (await cold.readOrders({ since: tok, fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "t1b")).frame?.text,
      ).toBe("=");
      const mut = await c.updateOrder({ id: "ord-001", status: "packed" }, { ifState: tok, opId: "op-real-1" }, "t4");
      expect(mut.frame?.kind === "delta" && (mut.frame?.text ?? "").includes('~ ord-001 /status: "pending"→"packed"')).toBe(true);
      expect(mut.frame?.text ?? "").not.toContain("+ ord-001");
      expect(mut.frame?.text ?? "").not.toContain("cardToken=");
      expect(parseToken(mut.frame?.token ?? "").viewSig?.fieldsTag).toBe(parseToken(tok).viewSig?.fieldsTag);
      expect(parseToken(mut.frame?.token ?? "").viewSig?.cutKey).toBe(parseToken(tok).viewSig?.cutKey);
      const tokItems = (await c.readOrders({ fields: ["status", "items"], budget: 75, format: "compact" }, "t4b")).frame?.token ?? "";
      const mut3 = await c.updateOrder({ id: "ord-003", status: "packed" }, { ifState: tokItems, opId: "op-real-3" }, "t4c");
      expect(mut3.frame?.kind === "delta" && (mut3.frame?.text ?? "").includes('~ ord-003 /status: "pending"→"packed"')).toBe(true);
      expect((await cold.updateOrder({ id: "ord-001", status: "packed" }, { ifState: tok, opId: "op-real-1" }, "t5")).frame?.text).toBe(
        mut.frame?.text,
      );
    });
  });

  test("[E2E-SHOP-002] [E2E-SHOP-003] CAS_CONFLICT divergence honors window cuts and renders >=2 upstream deltas", async () => {
    await withTempDir(async (dir) => {
      const { readOrders, fullToken, updateOrder } = shopClient(
        createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") }),
      );
      const winTok =
        (await readOrders({ fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "div-win")).frame?.token ?? "";
      await updateOrder({ id: "ord-001", status: "shipped" }, { ifState: await fullToken("div-full"), opId: "op-div-1" }, "div-u1");
      await updateOrder({ id: "ord-004", status: "canceled" }, { ifState: await fullToken("div-full-2"), opId: "op-div-2" }, "div-u2");
      const conflict = await updateOrder({ id: "ord-001", status: "canceled" }, { ifState: winTok, opId: "op-div-3" }, "div-c");
      expect(conflict.error?.code).toBe("CAS_CONFLICT");
      expect(conflict.frame?.kind).toBe("delta");
      expect(conflict.frame?.text ?? "").toContain("~ ord-001 /status:");
      expect(parseToken(conflict.frame?.token ?? "").viewSig?.cutKey).toBe(parseToken(winTok).viewSig?.cutKey);
      expect(conflict.frame?.text ?? "").not.toContain("ord-003");
      expect(conflict.frame?.text ?? "").not.toContain("ord-004");
      expect(conflict.frame?.text ?? "").not.toContain("spam-01");

      const c2 = shopClient(createShopApp({ cacheDir: join(dir, "c2"), stateDir: join(dir, "s2") }));
      const staleTok = await c2.fullToken("multi-base");
      await c2.updateOrder({ id: "ord-002", status: "packed" }, { ifState: staleTok, opId: "op-m1" }, "multi-u1");
      await c2.updateOrder({ id: "ord-003", status: "packed" }, { ifState: await c2.fullToken("multi-mid"), opId: "op-m2" }, "multi-u2");
      const multi = await c2.updateOrder({ id: "ord-001", status: "shipped" }, { ifState: staleTok, opId: "op-m3" }, "multi-c");
      expect(multi.exitCode === 4 && multi.error?.code === "CAS_CONFLICT").toBe(true);
      expect(multi.frame?.kind).toBe("delta");
      expect(multi.frame?.text ?? "").toContain("~ ord-002 /status:");
      expect(multi.frame?.text ?? "").toContain("~ ord-003 /status:");
      expect(multi.frame?.text ?? "").not.toContain("+ ord-001");
    });
  });

  test("[E2E-SHOP-004] [E2E-SHOP-005] [E2E-SHOP-008] validation, json secret masking, widening, and GATE_TIMEOUT anchoring", async () => {
    await withTempDir(async (dir) => {
      const { readOrders, fullToken, updateOrder } = shopClient(
        createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") }),
      );
      const tok = await fullToken("val-base");
      const emptySku = await updateOrder({ id: "ord-001", addSku: "", qty: 1 }, { ifState: tok, opId: "op-empty-sku" }, "val-empty");
      expect(emptySku.exitCode === 1 && emptySku.error?.code === "INVALID_ARGS").toBe(true);
      for (const badQty of [0, -5] as const) {
        const bad = await updateOrder({ id: "ord-001", addSku: "sku-7", qty: badQty }, { ifState: tok, opId: `op-q-${badQty}` }, "val-q");
        expect(bad.exitCode === 1 && bad.error?.code === "INVALID_ARGS").toBe(true);
      }
      const parsed = JSON.parse((await readOrders({ format: "json" }, "val-json")).frame?.json ?? "{}") as {
        readonly entities: readonly { cardToken?: string; items?: Record<string, unknown> }[];
      };
      expect(parsed.entities[0]?.cardToken).toBe("[REDACTED]");
      const ord1Items = parsed.entities[0]?.items ?? {};
      expect(Object.hasOwn(ord1Items, "") || Object.hasOwn(ord1Items, "sku-7")).toBe(false);

      const narrow = (await readOrders({ fields: ["status"], format: "compact" }, "wid-narrow")).frame?.token ?? "";
      const widened = await readOrders({ since: narrow, fields: ["status", "tier"], format: "compact" }, "wid-wide");
      expect(widened.frame?.kind).toBe("delta");
      expect(widened.frame?.text ?? "").toContain('~ ord-001 +/tier "vip"');
      expect(widened.frame?.text ?? "").not.toContain("+ ord-001");
      const postMut = await updateOrder({ id: "ord-002", status: "packed" }, { ifState: narrow, opId: "op-wid-mut" }, "wid-mut");
      const postWidened = await readOrders(
        { since: postMut.frame?.token ?? "", fields: ["status", "tier"], format: "compact" },
        "wid-post",
      );
      expect(postWidened.frame?.kind === "delta" && (postWidened.frame?.text ?? "").includes('~ ord-001 +/tier "vip"')).toBe(true);
      const afterNarrow =
        (await readOrders({ fields: ["status"], after: "spam-05", budget: 60, format: "compact" }, "wid-a1")).frame?.token ?? "";
      const afterWide = await readOrders(
        { since: afterNarrow, fields: ["status", "tier"], after: "spam-05", budget: 60, format: "compact" },
        "wid-a2",
      );
      expect(afterWide.frame?.kind === "delta" && (afterWide.frame?.text ?? "").includes('~ spam-06 +/tier "std"')).toBe(true);

      const mTok = (await readOrders({ fields: ["customer", "tier"], format: "compact" }, "gt-mask")).frame?.token ?? "";
      const gtMasked = await updateOrder(
        { id: "ord-001", status: "packed" },
        { ifState: mTok, opId: "op-gt-m", until: "etaMin <= 0", timeoutMs: 30, format: "compact" },
        "gt-m",
      );
      expect(
        gtMasked.exitCode === 5 &&
          !(gtMasked.frame?.text ?? "").includes("ship=") &&
          !(gtMasked.frame?.text ?? "").includes("cardToken=") &&
          !(gtMasked.frame?.text ?? "").includes("items=") &&
          !(gtMasked.frame?.text ?? "").includes("status="),
      ).toBe(true);
      expect(parseToken(gtMasked.frame?.token ?? "").viewSig?.fieldsTag).toBe(parseToken(mTok).viewSig?.fieldsTag);

      const winTok =
        (await readOrders({ fields: ["status", "ship", "items"], budget: 30, format: "compact" }, "gt-win")).frame?.token ?? "";
      const gtWin = await updateOrder(
        { id: "ord-001", status: "packed" },
        { ifState: winTok, opId: "op-gt-win", until: "etaMin <= 0", timeoutMs: 30, format: "compact" },
        "gt-w",
      );
      expect(gtWin.exitCode).toBe(5);
      expect(gtWin.frame?.text ?? "").not.toContain("ord-002");
      expect(gtWin.frame?.text ?? "").not.toContain("ord-003");
      expect(gtWin.frame?.text ?? "").not.toContain("spam-01");
      expect(parseToken(gtWin.frame?.token ?? "").viewSig?.cutKey).toBe("ord-001");

      const realTok = await fullToken("gt-real");
      const gtTok =
        (
          await updateOrder(
            { id: "ord-003", status: "canceled" },
            { ifState: realTok, opId: "op-gt-a", until: "etaMin <= 0", timeoutMs: 30, format: "compact" },
            "gt-a",
          )
        ).frame?.token ?? "";
      expect(parseToken(gtTok).state).toBe(parseToken(realTok).state);
      await updateOrder({ id: "ord-004", status: "packed" }, { ifState: realTok, opId: "op-gt-b" }, "gt-b");
      const afterGt = await readOrders({ since: gtTok, format: "compact" }, "gt-next");
      expect(afterGt.frame?.kind === "delta" && (afterGt.frame?.text ?? "").includes('~ ord-004 /status: "pending"→"packed"')).toBe(true);
    });
  });

  test("[E2E-SHOP-006] [E2E-SHOP-007] [E2E-SHOP-009] upstream DB edits without CAS bump, vip reveal, and slash%2Fkey pagination", async () => {
    await withTempDir(async (dir) => {
      const dbDir = join(dir, "qa-db");
      await withEnv({ DYFFR_QA_DB: dbDir }, async () => {
        const { readOrders, fullToken, updateOrder } = shopClient(
          createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") }),
        );
        const winTok =
          (await readOrders({ fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "up-win")).frame?.token ?? "";
        const ordersPath = join(dbDir, "orders.json");
        const raw = JSON.parse(readFileSync(ordersPath, "utf8")) as JsonObject[];
        writeFileSync(ordersPath, JSON.stringify(raw.map((o) => (o["id"] === "ord-001" ? { ...o, status: "packed" } : o))));
        expect(
          (await readOrders({ since: winTok, fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "up-poll")).frame
            ?.text ?? "",
        ).toContain('~ ord-001 /status: "pending"→"packed"');

        const afterEdit = JSON.parse(readFileSync(ordersPath, "utf8")) as JsonObject[];
        writeFileSync(ordersPath, JSON.stringify(afterEdit.filter((o) => o["id"] !== "spam-02")));
        await updateOrder({ id: "ord-001", status: "packed" }, { opId: "op-offwin-bump" }, "up-bump");
        const delPoll = await readOrders({ since: winTok, fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "up-del");
        expect(parseToken(delPoll.frame?.token ?? "").state).not.toBe(parseToken(winTok).state);
        expect(delPoll.frame?.text ?? "").not.toMatch(/^< /m);
        expect(delPoll.frame?.text ?? "").toContain("/19 ");

        const promoted = raw.map((o) => (o["id"] === "ord-004" ? { ...o, tier: "vip" } : o));
        writeFileSync(ordersPath, JSON.stringify(promoted));
        const baseTok =
          (await readOrders({ fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "ent-base")).frame?.token ?? "";
        expect(baseTok).toContain("cord-004");
        writeFileSync(ordersPath, JSON.stringify(promoted.filter((o) => o["id"] !== "ord-004")));
        await updateOrder({ id: "ord-003", status: "packed" }, { ifState: await fullToken("ent-full"), opId: "op-ent-b" }, "ent-b");
        const entPoll = await readOrders(
          { since: baseTok, fields: ["status", "ship", "items"], budget: 75, format: "compact" },
          "ent-poll",
        );
        expect(entPoll.frame?.text ?? "").toContain("- ord-004");
        expect(entPoll.frame?.text ?? "").toMatch(/^> ord-002 /m);
        expect(entPoll.frame?.text ?? "").not.toMatch(/^< /m);

        writeFileSync(
          ordersPath,
          JSON.stringify([
            {
              id: "a",
              customer: "c1",
              tier: "std",
              status: "pending",
              ship: { city: "A", zip: "1", note: "" },
              items: {},
              etaMin: 10,
              updatedAt: "t1",
              cardToken: "tok_1",
              reqId: "r1",
            },
            {
              id: "slash/key",
              customer: "c2",
              tier: "std",
              status: "pending",
              ship: { city: "B-padding-to-trigger-budget-cut", zip: "2", note: "" },
              items: {},
              etaMin: 10,
              updatedAt: "t1",
              cardToken: "tok_2",
              reqId: "r2",
            },
            {
              id: "z",
              customer: "c3",
              tier: "std",
              status: "pending-very-long-trailing-padding-to-exclude-z-from-page-one-1234567890",
              ship: { city: "C", zip: "3", note: "" },
              items: {},
              etaMin: 10,
              updatedAt: "t1",
              cardToken: "tok_3",
              reqId: "r3",
            },
          ]),
        );
        const p1 = await readOrders({ fields: ["status"], budget: 28, format: "compact" }, "slash-p1");
        expect(p1.frame?.token ?? "").toContain("cslash%2Fkey");
        const printedCut = (p1.frame?.text ?? "").split("\n").at(-1)?.split(">").at(-1)?.trim() ?? "";
        expect(printedCut).toBe("slash%2Fkey");
        const p2 = await readOrders({ fields: ["status"], after: printedCut, format: "compact" }, "slash-p2");
        expect((p2.frame?.text ?? "").includes("z") && !(p2.frame?.text ?? "").includes("slash/key")).toBe(true);
        const p2Raw = await readOrders({ fields: ["status"], after: "slash/key", format: "compact" }, "slash-p2-raw");
        expect((p2Raw.frame?.text ?? "").includes("z") && !(p2Raw.frame?.text ?? "").includes("slash/key")).toBe(true);
      });
    });
  });

  test("shop store API idempotency and preview edges", async () => {
    const api = createStoreApi();
    expect(await api.findOrderByOpId("op-missing")).toBe(null);
    const committed = await api.patchOrder("ord-001", { id: "ord-001", status: "packed" }, { ifMatch: "v1", idempotencyKey: "op-shop-1" });
    if (committed.kind !== "committed") throw new TypeError("expected committed outcome");
    expect((await api.findOrderByOpId("op-shop-1"))?.etag).toBe(committed.cas);
    const replay = await api.patchOrder("ord-002", { id: "ord-002", status: "shipped" }, { ifMatch: "v1", idempotencyKey: "op-shop-1" });
    expect(replay.kind === "committed" && replay.cas).toBe(committed.cas);
    expect(api.previewPatchOrder("ord-003", { id: "ord-003", city: "Austin" })[0]?.ship.city).toBe("Austin");
    expect(api.previewPatchOrder("ord-404", { id: "ord-404", city: "Austin" })).toStrictEqual([]);
  });
});
