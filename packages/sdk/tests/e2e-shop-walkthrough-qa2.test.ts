import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { JsonObject, TransportInvocationResult } from "@dyffr/contracts";
import { parseToken } from "@dyffr/viewsig";
import { createShopApp } from "../../../examples/shop/src/shop.wire";
import { withEnv, withTempDir } from "../../../scripts/test-invariants";

type Sync = TransportInvocationResult extends never ? never : Record<string, unknown>;

async function readOrders(app: ReturnType<typeof createShopApp>, sync: Sync, traceId: string): Promise<TransportInvocationResult> {
  return app.invoke({ command: "orders", args: {}, sync, traceId });
}

async function fullToken(app: ReturnType<typeof createShopApp>, traceId: string): Promise<string> {
  const res = await readOrders(app, { format: "compact" }, traceId);
  return res.frame?.token ?? "";
}

async function updateOrder(
  app: ReturnType<typeof createShopApp>,
  args: JsonObject,
  sync: Sync,
  traceId: string,
): Promise<TransportInvocationResult> {
  return app.invoke({ command: "updateOrder", args, sync, traceId });
}

describe("shop walkthrough turn 6 (companion)", () => {
  test("[E2E-SHOP-002] CAS_CONFLICT divergence frame honors ViewSig window cut without leaking out-of-cut entities", async () => {
    await withTempDir(async (dir) => {
      const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
      const win = await readOrders(app, { fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "div-win");
      const winTok = win.frame?.token ?? "";
      const full = await fullToken(app, "div-full");
      await updateOrder(app, { id: "ord-001", status: "shipped" }, { ifState: full, opId: "op-div-1" }, "div-u1");
      const full2 = await fullToken(app, "div-full-2");
      await updateOrder(app, { id: "ord-004", status: "canceled" }, { ifState: full2, opId: "op-div-2" }, "div-u2");
      const conflict = await updateOrder(app, { id: "ord-001", status: "canceled" }, { ifState: winTok, opId: "op-div-3" }, "div-c");
      expect(conflict.exitCode).toBe(4);
      expect(conflict.error?.code).toBe("CAS_CONFLICT");
      expect(conflict.frame?.text ?? "").not.toContain("ord-003");
      expect(conflict.frame?.text ?? "").not.toContain("ord-004");
      expect(conflict.frame?.text ?? "").not.toContain("spam-01");
    });
  });

  test("[E2E-SHOP-003] trailer-less CAS_CONFLICT with >=2 upstream changes emits exact ~ divergence instead of snapshot", async () => {
    await withTempDir(async (dir) => {
      const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
      const staleTok = await fullToken(app, "multi-base");
      await updateOrder(app, { id: "ord-002", status: "packed" }, { ifState: staleTok, opId: "op-m1" }, "multi-u1");
      const midTok = await fullToken(app, "multi-mid");
      await updateOrder(app, { id: "ord-003", status: "packed" }, { ifState: midTok, opId: "op-m2" }, "multi-u2");
      const conflict = await updateOrder(app, { id: "ord-001", status: "shipped" }, { ifState: staleTok, opId: "op-m3" }, "multi-c");
      expect(conflict.exitCode).toBe(4);
      expect(conflict.error?.code).toBe("CAS_CONFLICT");
      expect(conflict.frame?.kind).toBe("delta");
      expect(conflict.frame?.text ?? "").toContain("~ ord-002 /status:");
      expect(conflict.frame?.text ?? "").toContain("~ ord-003 /status:");
      expect(conflict.frame?.text ?? "").not.toContain("+ ord-001");
    });
  });

  test("[E2E-SHOP-004] shop rejects empty addSku and non-positive qty and masks secrets in --format json", async () => {
    await withTempDir(async (dir) => {
      const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
      const tok = await fullToken(app, "val-base");
      const emptySku = await updateOrder(
        app,
        { id: "ord-001", addSku: "", qty: 1 },
        { ifState: tok, opId: "op-empty-sku" },
        "val-empty-sku",
      );
      expect(emptySku.exitCode).toBe(1);
      for (const badQty of [0, -5] as const) {
        const badQtyRes = await updateOrder(
          app,
          { id: "ord-001", addSku: "sku-7", qty: badQty },
          { ifState: tok, opId: `op-qty-${String(badQty)}` },
          `val-qty-${String(badQty)}`,
        );
        expect(badQtyRes.exitCode).toBe(1);
      }
      const jsonRead = await readOrders(app, { format: "json" }, "val-json");
      expect(jsonRead.exitCode).toBe(0);
      const parsed = JSON.parse(jsonRead.frame?.json ?? "{}") as { readonly entities: readonly Record<string, JsonObject | string>[] };
      expect(String(parsed.entities[0]?.["cardToken"] ?? "").startsWith("hmac:")).toBe(false);
    });
  });

  test("[E2E-SHOP-005] pure field widening on shop emits ~ +/tier delta ops instead of full snapshot", async () => {
    await withTempDir(async (dir) => {
      const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
      const narrow = await readOrders(app, { fields: ["status"], format: "compact" }, "wid-narrow");
      const widened = await readOrders(
        app,
        { since: narrow.frame?.token ?? "", fields: ["status", "tier"], format: "compact" },
        "wid-wide",
      );
      expect(widened.exitCode).toBe(0);
      expect(widened.frame?.kind).toBe("delta");
      expect(widened.frame?.text ?? "").toContain('~ ord-001 +/tier "vip"');
      expect(widened.frame?.text ?? "").not.toContain("+ ord-001");
    });
  });

  test("[E2E-SHOP-006] windowed --since poll detects direct upstream orders.json edits without CAS bump", async () => {
    await withTempDir(async (dir) => {
      const dbDir = join(dir, "qa-db");
      await withEnv({ DYFFR_QA_DB: dbDir }, async () => {
        const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
        const win = await readOrders(app, { fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "up-win");
        const winTok = win.frame?.token ?? "";
        const ordersPath = join(dbDir, "orders.json");
        const raw = JSON.parse(readFileSync(ordersPath, "utf8")) as JsonObject[];
        const edited = raw.map((o) => (o["id"] === "ord-001" ? { ...o, status: "packed" } : o));
        writeFileSync(ordersPath, JSON.stringify(edited));
        const poll = await readOrders(
          app,
          { since: winTok, fields: ["status", "ship", "items"], budget: 75, format: "compact" },
          "up-poll",
        );
        expect(poll.exitCode).toBe(0);
        expect(poll.frame?.text).not.toBe("=");
        expect(poll.frame?.text ?? "").toContain('~ ord-001 /status: "pending"→"packed"');
      });
    });
  });

  test("[E2E-SHOP-007] deleting in-window vip reveals entrant inside prior cutKey and rejects unrevealed blind-spot writes", async () => {
    await withTempDir(async (dir) => {
      const dbDir = join(dir, "qa-db");
      await withEnv({ DYFFR_QA_DB: dbDir }, async () => {
        const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
        const initTok = await fullToken(app, "ent-seed");
        await updateOrder(app, { id: "ord-003", status: "pending" }, { ifState: initTok, opId: "op-ent-init" }, "ent-init");
        const ordersPath = join(dbDir, "orders.json");
        const raw = JSON.parse(readFileSync(ordersPath, "utf8")) as JsonObject[];
        const promoted = raw.map((o) => (o["id"] === "ord-004" ? { ...o, tier: "vip" } : o));
        writeFileSync(ordersPath, JSON.stringify(promoted));
        const baseRead = await readOrders(app, { fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "ent-base");
        const baseTok = baseRead.frame?.token ?? "";
        expect(baseTok).toContain("cord-004");
        expect(baseRead.frame?.text ?? "").not.toContain("ord-002");
        const afterDelete = promoted.filter((o) => o["id"] !== "ord-004");
        writeFileSync(ordersPath, JSON.stringify(afterDelete));
        const fullNow = await fullToken(app, "ent-full");
        await updateOrder(app, { id: "ord-003", status: "packed" }, { ifState: fullNow, opId: "op-ent-bump" }, "ent-bump");
        const poll = await readOrders(
          app,
          { since: baseTok, fields: ["status", "ship", "items"], budget: 75, format: "compact" },
          "ent-poll",
        );
        expect(poll.exitCode).toBe(0);
        expect(poll.frame?.text ?? "").toMatch(/^> ord-002 /m);
        expect(poll.frame?.text ?? "").not.toMatch(/^< /m);
      });
    });
  });

  test("[E2E-SHOP-008] shop GATE_TIMEOUT frame respects field mask and emits anchored StateDigest for next delta", async () => {
    await withTempDir(async (dir) => {
      const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
      const masked = await readOrders(app, { fields: ["customer", "tier"], format: "compact" }, "gt-mask-base");
      const mTok = masked.frame?.token ?? "";
      const gtMasked = await updateOrder(
        app,
        { id: "ord-001", status: "packed" },
        { ifState: mTok, opId: "op-gt-mask", until: "etaMin <= 0", timeoutMs: 30, format: "compact" },
        "gt-mask-to",
      );
      expect(gtMasked.exitCode).toBe(5);
      expect(gtMasked.frame?.text ?? "").not.toContain("ship=");
      expect(gtMasked.frame?.text ?? "").not.toContain("items=");
      expect(gtMasked.frame?.text ?? "").not.toContain("cardToken=");

      const realTok = await fullToken(app, "gt-real-base");
      const gtFull = await updateOrder(
        app,
        { id: "ord-003", status: "canceled" },
        { ifState: realTok, opId: "op-gt-anchor", until: "etaMin <= 0", timeoutMs: 30, format: "compact" },
        "gt-anchor-to",
      );
      expect(gtFull.exitCode).toBe(5);
      const gtTok = gtFull.frame?.token ?? "";
      expect(parseToken(gtTok).state).toBe(parseToken(realTok).state);
      await updateOrder(app, { id: "ord-004", status: "packed" }, { ifState: realTok, opId: "op-gt-bump" }, "gt-bump");
      const afterGt = await readOrders(app, { since: gtTok, format: "compact" }, "gt-next");
      expect(afterGt.frame?.kind).toBe("delta");
      expect(afterGt.frame?.text ?? "").toContain('~ ord-004 /status: "pending"→"packed"');
      expect(afterGt.frame?.text ?? "").not.toContain("+ ord-001");
    });
  });

  test("[E2E-SHOP-009] shop compact pagination cut_key with '/' replays into --after without page overlap", async () => {
    await withTempDir(async (dir) => {
      const dbDir = join(dir, "qa-db");
      await withEnv({ DYFFR_QA_DB: dbDir }, async () => {
        const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
        await fullToken(app, "slash-init");
        const ordersPath = join(dbDir, "orders.json");
        const seeded = [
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
        ];
        writeFileSync(ordersPath, JSON.stringify(seeded));
        const p1 = await readOrders(app, { fields: ["status"], budget: 28, format: "compact" }, "slash-p1");
        expect(p1.exitCode).toBe(0);
        const tok1 = p1.frame?.token ?? "";
        expect(tok1).toContain("cslash%2Fkey");
        const printedCut = (p1.frame?.text ?? "").split("\n").at(-1)?.split(">").at(-1)?.trim() ?? "";
        expect(printedCut).toBe("slash%2Fkey");
        const p2 = await readOrders(app, { fields: ["status"], after: printedCut, format: "compact" }, "slash-p2");
        expect(p2.exitCode).toBe(0);
        expect(p2.frame?.text ?? "").toContain("z");
        expect(p2.frame?.text ?? "").not.toContain("slash/key");
      });
    });
  });
});
