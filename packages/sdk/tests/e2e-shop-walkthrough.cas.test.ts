import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import type { TransportInvocationResult } from "@dyffr/contracts";
import { parseToken } from "@dyffr/viewsig";
import { createShopApp } from "../../../examples/shop/src/shop.wire";
import { assertMetamorphic, withEnv, withTempDir } from "../../../scripts/test-invariants";
import { shopClient } from "./fixtures";

describe("shop walkthrough turn 6", () => {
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
});
