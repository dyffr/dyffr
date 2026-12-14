import { describe, expect, test } from "bun:test";
import { bindEntityPolicy, createCodec, createMemoryBaselineRing } from "@dyffr/codec";
import { createShopApp } from "../../../examples/shop/src/shop.wire";
import { createStoreApi } from "../../../examples/shop/src/store-api.core";
import { createSqliteCrypto, openSqliteTasksDb, sqliteInvoke } from "../../../examples/stateful-sqlite/src/sqlite.core";
import type { SqliteTask } from "../../../examples/stateful-sqlite/src/sqlite.types";
import { createStatefulSqliteApp } from "../../../examples/stateful-sqlite/src/sqlite.wire";
import { withTempDir } from "../../../scripts/test-invariants";

const TaskPolicy = bindEntityPolicy<SqliteTask>("Task", { key: "id", volatile: ["updatedAt"] });

describe("stateful-sqlite example edges", () => {
  test("sqlite crypto persists its hmac key and derives stable digests", async () => {
    await withTempDir(async (dir) => {
      const db = openSqliteTasksDb(`${dir}/tasks.db`);
      const first = createSqliteCrypto(db);
      const second = createSqliteCrypto(db);
      expect(first.hmac("payload", "tasks.state")).toBe(second.hmac("payload", "tasks.state"));
      expect(first.hmac("payload", "tasks.state") === first.hmac("payload", "tasks.title")).toBe(false);
      expect(first.hmac("payload") === second.hmac("payload", "tasks.state")).toBe(false);
    });
  });

  test("rejects unknown commands and malformed --since tokens", async () => {
    const app = createStatefulSqliteApp();
    const unknown = await app.invoke({ command: "explode", args: {}, sync: {}, traceId: "sq-unk" });
    expect(unknown.outcome).toBe("ERROR");
    expect(unknown.exitCode).toBe(1);
    expect(unknown.error?.code).toBe("UNKNOWN_COMMAND");
    const badSince = await app.invoke({ command: "tasks", args: {}, sync: { since: "nope" }, traceId: "sq-since" });
    expect(badSince.outcome).toBe("ERROR");
    expect(badSince.exitCode).toBe(1);
    expect(badSince.error?.code).toBe("INVALID_TOKEN");
  });

  test("[E2E-SQLITE-001] filters tasks by state and serves unchanged fast frames", async () => {
    await withTempDir(async (dir) => {
      const app = createStatefulSqliteApp(`${dir}/tasks.db`);
      const openOnly = await app.invoke({ command: "tasks", args: { state: "open" }, sync: { format: "compact" }, traceId: "sq-open" });
      expect(openOnly.exitCode).toBe(0);
      expect(openOnly.frame?.text ?? "").toContain("task-1");
      expect(openOnly.frame?.text.includes("task-2")).toBe(false);
      const base = await app.invoke({ command: "tasks", args: {}, sync: { format: "compact" }, traceId: "sq-base" });
      const tok = base.frame?.token ?? "";
      const unchanged = await app.invoke({ command: "tasks", args: {}, sync: { since: tok, format: "compact" }, traceId: "sq-same" });
      expect(unchanged.exitCode).toBe(0);
      expect(unchanged.frame?.kind).toBe("unchanged");
      expect(unchanged.frame?.text).toBe("=");
    });
  });

  test("frames a delta against the cached ring baseline after a mutation", async () => {
    await withTempDir(async (dir) => {
      const app = createStatefulSqliteApp(`${dir}/tasks.db`);
      const base = await app.invoke({ command: "tasks", args: {}, sync: { format: "compact" }, traceId: "sq-d1" });
      const tok = base.frame?.token ?? "";
      const done = await app.invoke({ command: "completeTask", args: { id: "task-1" }, sync: { ifState: tok }, traceId: "sq-d2" });
      expect(done.exitCode).toBe(0);
      const after = await app.invoke({ command: "tasks", args: {}, sync: { since: tok, format: "compact" }, traceId: "sq-d3" });
      expect(after.exitCode).toBe(0);
      expect(after.frame?.text ?? "").toContain('state="done"');
      expect(after.frame?.text).not.toBe("=");
    });
  });

  test("[E2E-SQLITE-001] rejects malformed and mismatched --if-state tokens on completeTask", async () => {
    const app = createStatefulSqliteApp();
    const badToken = await app.invoke({ command: "completeTask", args: { id: "task-1" }, sync: { ifState: "garbage" }, traceId: "sq-c1" });
    expect(badToken.outcome).toBe("CONFLICT");
    expect(badToken.exitCode).toBe(4);
    expect(badToken.error?.code).toBe("INVALID_TOKEN");
    const base = await app.invoke({ command: "tasks", args: {}, sync: { format: "compact" }, traceId: "sq-c2" });
    const tok = base.frame?.token ?? "";
    const unbound = await app.invoke({
      command: "completeTask",
      args: { id: "task-1" },
      sync: { ifState: `${tok}~aw-99`, format: "compact" },
      traceId: "sq-c3",
    });
    expect(unbound.outcome).toBe("CONFLICT");
    expect(unbound.exitCode).toBe(4);
    expect(unbound.error?.code).toBe("CAS_CONFLICT");
    expect(unbound.error?.retryable).toBe(true);
    const stale = await app.invoke({ command: "completeTask", args: { id: "task-2" }, sync: { ifState: tok }, traceId: "sq-c4" });
    expect(stale.exitCode).toBe(0);
    const diverged = await app.invoke({ command: "completeTask", args: { id: "task-2" }, sync: { ifState: tok }, traceId: "sq-c5" });
    expect(diverged.exitCode).toBe(4);
    expect(diverged.frame?.text ?? "").toContain("task-2");
    expect(diverged.error?.expected ?? "").toBe((base.frame?.token ?? "").split(":")[1]?.split("~")[0] ?? "");
  });

  test("resolves stored scope filters for non-default token scopes", async () => {
    const app = createStatefulSqliteApp();
    const openView = await app.invoke({ command: "tasks", args: { state: "open" }, sync: { format: "compact" }, traceId: "sq-s1" });
    const openTok = openView.frame?.token ?? "";
    const complete = await app.invoke({ command: "completeTask", args: { id: "task-1" }, sync: { ifState: openTok }, traceId: "sq-s2" });
    expect(complete.exitCode).toBe(0);
    const fields = await app.invoke({
      command: "tasks",
      args: {},
      sync: { fields: ["id", "state"], format: "compact" },
      traceId: "sq-s3",
    });
    const fieldsTok = fields.frame?.token ?? "";
    expect(fieldsTok).toContain("~f");
    const viaFields = await app.invoke({
      command: "completeTask",
      args: { id: "task-2" },
      sync: { ifState: fieldsTok, format: "compact" },
      traceId: "sq-s4",
    });
    expect(viaFields.exitCode).toBe(0);
    expect(viaFields.error?.code).not.toBe("UNKNOWN_FIELDS_DIGEST");
  });

  test("sqliteInvoke covers the direct entrypoint including unknown commands", async () => {
    const db = openSqliteTasksDb(":memory:");
    const codec = createCodec(TaskPolicy, { crypto: createSqliteCrypto(db) });
    const ring = createMemoryBaselineRing<SqliteTask>({ maxEntriesPerScope: 8 });
    const unknown = await sqliteInvoke(codec, ring, { command: "nope", args: {}, sync: {}, traceId: "sq-x1" }, db);
    expect(unknown.error?.code).toBe("UNKNOWN_COMMAND");
    const ok = await sqliteInvoke(codec, ring, { command: "tasks", args: {}, sync: {}, traceId: "sq-x2" }, db);
    expect(ok.exitCode).toBe(0);
  });
});

describe("shop store api", () => {
  test("findOrderByOpId resolves idempotency replays and misses", async () => {
    const api = createStoreApi();
    expect(await api.findOrderByOpId("op-missing")).toBe(null);
    const committed = await api.patchOrder("ord-001", { id: "ord-001", status: "packed" }, { ifMatch: "v1", idempotencyKey: "op-shop-1" });
    if (committed.kind !== "committed") throw new TypeError("expected committed outcome");
    const found = await api.findOrderByOpId("op-shop-1");
    expect(found?.order.id).toBe("ord-001");
    expect(found?.etag).toBe(committed.cas);
    const replay = await api.patchOrder("ord-002", { id: "ord-002", status: "shipped" }, { ifMatch: "v1", idempotencyKey: "op-shop-1" });
    if (replay.kind !== "committed") throw new TypeError("expected committed replay");
    expect(replay.cas).toBe(committed.cas);
    const preview = api.previewPatchOrder("ord-003", { id: "ord-003", city: "Austin" });
    expect(preview.length).toBe(1);
    expect(preview[0]?.ship.city).toBe("Austin");
    expect(api.previewPatchOrder("ord-404", { id: "ord-404", city: "Austin" })).toStrictEqual([]);
  });
});

describe("shop app integration edges", () => {
  test("plan mode and token scope survive in-process app invocations", async () => {
    await withTempDir(async (dir) => {
      const shopApp = createShopApp({ cacheDir: `${dir}/cache`, stateDir: `${dir}/state` });
      const base = await shopApp.invoke({
        command: "orders",
        args: {},
        sync: { fields: ["status", "ship", "items"], budget: 75, format: "compact" },
        traceId: "shop-e1",
      });
      const tok = base.frame?.token ?? "";
      const unverified = await shopApp.invoke({
        command: "updateOrder",
        args: { id: "ord-001", city: "Boston" },
        sync: { plan: true },
        traceId: "shop-e2",
      });
      expect(unverified.exitCode).toBe(0);
      expect(unverified.frame?.text ?? "").toContain("precond=unverified");
      expect(unverified.frame?.text ?? "").toContain("/ship/city");
      const stale = await shopApp.invoke({
        command: "updateOrder",
        args: { id: "ord-001", status: "packed" },
        sync: { ifState: tok, opId: "op-shop-e1" },
        traceId: "shop-e3",
      });
      expect(stale.exitCode).toBe(0);
      const staleTok = stale.frame?.token ?? "";
      const moved = await shopApp.invoke({
        command: "updateOrder",
        args: { id: "ord-002", status: "shipped" },
        sync: { ifState: staleTok, opId: "op-shop-e2" },
        traceId: "shop-e4",
      });
      expect(moved.exitCode).toBe(0);
      const replayConflict = await shopApp.invoke({
        command: "updateOrder",
        args: { id: "ord-002", status: "shipped" },
        sync: { ifState: tok, opId: "op-shop-e2" },
        traceId: "shop-e5",
      });
      expect(replayConflict.error?.code).toBe("OP_ID_CONFLICT");
    });
  });
});
