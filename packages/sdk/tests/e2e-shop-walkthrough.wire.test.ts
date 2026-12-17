import { describe, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { JsonObject } from "@dyffr/contracts";
import { parseToken } from "@dyffr/viewsig";
import { createShopApp } from "../../../examples/shop/src/shop.wire";
import { createStoreApi } from "../../../examples/shop/src/store-api.core";
import { withEnv, withTempDir } from "../../../scripts/test-invariants";
import { type ShopClient, shopClient } from "./fixtures";

async function expectViewWidening(c: ShopClient): Promise<void> {
  const narrow = (await c.readOrders({ fields: ["status"], format: "compact" }, "wid-narrow")).frame?.token ?? "";
  const widened = await c.readOrders({ since: narrow, fields: ["status", "tier"], format: "compact" }, "wid-wide");
  expect(widened.frame?.kind).toBe("delta");
  expect(widened.frame?.text ?? "").toContain('~ ord-001 +/tier "vip"');
  expect(widened.frame?.text ?? "").not.toContain("+ ord-001");
  const postMut = await c.updateOrder({ id: "ord-002", status: "packed" }, { ifState: narrow, opId: "op-wid-mut" }, "wid-mut");
  const postWidened = await c.readOrders({ since: postMut.frame?.token ?? "", fields: ["status", "tier"], format: "compact" }, "wid-post");
  expect(postWidened.frame?.kind === "delta" && (postWidened.frame?.text ?? "").includes('~ ord-001 +/tier "vip"')).toBe(true);
  const afterNarrow =
    (await c.readOrders({ fields: ["status"], after: "spam-05", budget: 60, format: "compact" }, "wid-a1")).frame?.token ?? "";
  const afterWide = await c.readOrders(
    { since: afterNarrow, fields: ["status", "tier"], after: "spam-05", budget: 60, format: "compact" },
    "wid-a2",
  );
  expect(afterWide.frame?.kind === "delta" && (afterWide.frame?.text ?? "").includes('~ spam-06 +/tier "std"')).toBe(true);
}

async function expectGateTimeoutMasked(c: ShopClient): Promise<void> {
  const mTok = (await c.readOrders({ fields: ["customer", "tier"], format: "compact" }, "gt-mask")).frame?.token ?? "";
  const gtMasked = await c.updateOrder(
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
}

async function expectGateTimeoutWindowAndAnchor(c: ShopClient): Promise<void> {
  const winTok = (await c.readOrders({ fields: ["status", "ship", "items"], budget: 30, format: "compact" }, "gt-win")).frame?.token ?? "";
  const gtWin = await c.updateOrder(
    { id: "ord-001", status: "packed" },
    { ifState: winTok, opId: "op-gt-win", until: "etaMin <= 0", timeoutMs: 30, format: "compact" },
    "gt-w",
  );
  expect(gtWin.exitCode).toBe(5);
  expect(gtWin.frame?.text ?? "").not.toContain("ord-002");
  expect(gtWin.frame?.text ?? "").not.toContain("ord-003");
  expect(gtWin.frame?.text ?? "").not.toContain("spam-01");
  expect(parseToken(gtWin.frame?.token ?? "").viewSig?.cutKey).toBe("ord-001");
  const realTok = await c.fullToken("gt-real");
  const gtTok =
    (
      await c.updateOrder(
        { id: "ord-003", status: "canceled" },
        { ifState: realTok, opId: "op-gt-a", until: "etaMin <= 0", timeoutMs: 30, format: "compact" },
        "gt-a",
      )
    ).frame?.token ?? "";
  expect(parseToken(gtTok).state).toBe(parseToken(realTok).state);
  await c.updateOrder({ id: "ord-004", status: "packed" }, { ifState: realTok, opId: "op-gt-b" }, "gt-b");
  const afterGt = await c.readOrders({ since: gtTok, format: "compact" }, "gt-next");
  expect(afterGt.frame?.kind === "delta" && (afterGt.frame?.text ?? "").includes('~ ord-004 /status: "pending"→"packed"')).toBe(true);
}

async function expectVipEntitlement(c: ShopClient, ordersPath: string, raw: readonly JsonObject[]): Promise<void> {
  const promoted = raw.map((o) => (o["id"] === "ord-004" ? { ...o, tier: "vip" } : o));
  writeFileSync(ordersPath, JSON.stringify(promoted));
  const baseTok =
    (await c.readOrders({ fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "ent-base")).frame?.token ?? "";
  expect(baseTok).toContain("cord-004");
  writeFileSync(ordersPath, JSON.stringify(promoted.filter((o) => o["id"] !== "ord-004")));
  await c.updateOrder({ id: "ord-003", status: "packed" }, { ifState: await c.fullToken("ent-full"), opId: "op-ent-b" }, "ent-b");
  const entPoll = await c.readOrders({ since: baseTok, fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "ent-poll");
  expect(entPoll.frame?.text ?? "").toContain("- ord-004");
  expect(entPoll.frame?.text ?? "").toMatch(/^> ord-002 /m);
  expect(entPoll.frame?.text ?? "").not.toMatch(/^< /m);
}

async function expectSlashKeyPagination(c: ShopClient, ordersPath: string): Promise<void> {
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
  const p1 = await c.readOrders({ fields: ["status"], budget: 28, format: "compact" }, "slash-p1");
  expect(p1.frame?.token ?? "").toContain("cslash%2Fkey");
  const printedCut = (p1.frame?.text ?? "").split("\n").at(-1)?.split(">").at(-1)?.trim() ?? "";
  expect(printedCut).toBe("slash%2Fkey");
  const p2 = await c.readOrders({ fields: ["status"], after: printedCut, format: "compact" }, "slash-p2");
  expect((p2.frame?.text ?? "").includes("z") && !(p2.frame?.text ?? "").includes("slash/key")).toBe(true);
  const p2Raw = await c.readOrders({ fields: ["status"], after: "slash/key", format: "compact" }, "slash-p2-raw");
  expect((p2Raw.frame?.text ?? "").includes("z") && !(p2Raw.frame?.text ?? "").includes("slash/key")).toBe(true);
}

describe("shop walkthrough validation and wire edges", () => {
  test("[E2E-SHOP-004] [E2E-SHOP-005] [E2E-SHOP-008] validation, json secret masking, widening, and GATE_TIMEOUT anchoring", async () => {
    await withTempDir(async (dir) => {
      const c = shopClient(createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") }));
      const tok = await c.fullToken("val-base");
      const emptySku = await c.updateOrder({ id: "ord-001", addSku: "", qty: 1 }, { ifState: tok, opId: "op-empty-sku" }, "val-empty");
      expect(emptySku.exitCode === 1 && emptySku.error?.code === "INVALID_ARGS").toBe(true);
      for (const badQty of [0, -5] as const) {
        const bad = await c.updateOrder({ id: "ord-001", addSku: "sku-7", qty: badQty }, { ifState: tok, opId: `op-q-${badQty}` }, "val-q");
        expect(bad.exitCode === 1 && bad.error?.code === "INVALID_ARGS").toBe(true);
      }
      const parsed = JSON.parse((await c.readOrders({ format: "json" }, "val-json")).frame?.json ?? "{}") as {
        readonly entities: readonly { cardToken?: string; items?: Record<string, unknown> }[];
      };
      expect(parsed.entities[0]?.cardToken).toBe("[REDACTED]");
      const ord1Items = parsed.entities[0]?.items ?? {};
      expect(Object.hasOwn(ord1Items, "") || Object.hasOwn(ord1Items, "sku-7")).toBe(false);
      await expectViewWidening(c);
      await expectGateTimeoutMasked(c);
      await expectGateTimeoutWindowAndAnchor(c);
    });
  });

  test("[E2E-SHOP-006] [E2E-SHOP-007] [E2E-SHOP-009] upstream DB edits without CAS bump, vip reveal, and slash%2Fkey pagination", async () => {
    await withTempDir(async (dir) => {
      const dbDir = join(dir, "qa-db");
      await withEnv({ DYFFR_QA_DB: dbDir }, async () => {
        const c = shopClient(createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") }));
        const winTok =
          (await c.readOrders({ fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "up-win")).frame?.token ?? "";
        const ordersPath = join(dbDir, "orders.json");
        const raw = JSON.parse(readFileSync(ordersPath, "utf8")) as JsonObject[];
        writeFileSync(ordersPath, JSON.stringify(raw.map((o) => (o["id"] === "ord-001" ? { ...o, status: "packed" } : o))));
        expect(
          (await c.readOrders({ since: winTok, fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "up-poll")).frame
            ?.text ?? "",
        ).toContain('~ ord-001 /status: "pending"→"packed"');
        const afterEdit = JSON.parse(readFileSync(ordersPath, "utf8")) as JsonObject[];
        writeFileSync(ordersPath, JSON.stringify(afterEdit.filter((o) => o["id"] !== "spam-02")));
        await c.updateOrder({ id: "ord-001", status: "packed" }, { opId: "op-offwin-bump" }, "up-bump");
        const delPoll = await c.readOrders({ since: winTok, fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "up-del");
        expect(parseToken(delPoll.frame?.token ?? "").state).not.toBe(parseToken(winTok).state);
        expect(delPoll.frame?.text ?? "").not.toMatch(/^< /m);
        expect(delPoll.frame?.text ?? "").toContain("/19 ");
        await expectVipEntitlement(c, ordersPath, raw);
        await expectSlashKeyPagination(c, ordersPath);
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
