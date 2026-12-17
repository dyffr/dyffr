import { describe, expect, test } from "bun:test";
import { bindEntityPolicy, createCodec, createMemoryBaselineRing } from "@dyffr/codec";
import { createSqliteCrypto, openSqliteTasksDb, sqliteInvoke } from "../../../examples/stateful-sqlite/src/sqlite.core";
import type { SqliteTask } from "../../../examples/stateful-sqlite/src/sqlite.types";
import { createStatefulSqliteApp } from "../../../examples/stateful-sqlite/src/sqlite.wire";
import { withTempDir } from "../../../scripts/test-invariants";

const TaskPolicy = bindEntityPolicy<SqliteTask>("Task", { key: "id", volatile: ["updatedAt"] });

describe("stateful-sqlite example integration", () => {
  test("sqlite crypto persists key across opens and sqliteInvoke handles direct entry", async () => {
    await withTempDir(async (dir) => {
      const db = openSqliteTasksDb(`${dir}/tasks.db`);
      const c1 = createSqliteCrypto(db);
      const c2 = createSqliteCrypto(db);
      expect(c1.hmac("payload", "tasks.state")).toBe(c2.hmac("payload", "tasks.state"));
      expect(c1.hmac("payload", "tasks.state")).not.toBe(c1.hmac("payload", "tasks.title"));

      const memDb = openSqliteTasksDb(":memory:");
      const codec = createCodec(TaskPolicy, { crypto: createSqliteCrypto(memDb) });
      const ring = createMemoryBaselineRing<SqliteTask>({ maxEntriesPerScope: 8 });
      expect((await sqliteInvoke(codec, ring, { command: "nope", args: {}, sync: {}, traceId: "sq-x1" }, memDb)).error?.code).toBe(
        "UNKNOWN_COMMAND",
      );
      expect((await sqliteInvoke(codec, ring, { command: "tasks", args: {}, sync: {}, traceId: "sq-x2" }, memDb)).exitCode).toBe(0);
    });
  });

  test("[E2E-SQLITE-001] filters, serves fast = frames, frames ring deltas, resolves scopes, and rejects stale/bad tokens", async () => {
    await withTempDir(async (dir) => {
      const app = createStatefulSqliteApp(`${dir}/tasks.db`);
      expect((await app.invoke({ command: "explode", args: {}, sync: {}, traceId: "sq-unk" })).error?.code).toBe("UNKNOWN_COMMAND");
      expect((await app.invoke({ command: "tasks", args: {}, sync: { since: "nope" }, traceId: "sq-bad" })).error?.code).toBe(
        "INVALID_TOKEN",
      );

      const openOnly = await app.invoke({ command: "tasks", args: { state: "open" }, sync: { format: "compact" }, traceId: "sq-open" });
      expect((openOnly.frame?.text ?? "").includes("task-1") && !(openOnly.frame?.text ?? "").includes("task-2")).toBe(true);

      const base = await app.invoke({ command: "tasks", args: {}, sync: { format: "compact" }, traceId: "sq-base" });
      const tok = base.frame?.token ?? "";
      expect(
        (await app.invoke({ command: "tasks", args: {}, sync: { since: tok, format: "compact" }, traceId: "sq-same" })).frame?.text,
      ).toBe("=");

      expect(
        (await app.invoke({ command: "completeTask", args: { id: "task-1" }, sync: { ifState: tok }, traceId: "sq-d2" })).exitCode,
      ).toBe(0);
      expect(
        (await app.invoke({ command: "tasks", args: {}, sync: { since: tok, format: "compact" }, traceId: "sq-d3" })).frame?.text ?? "",
      ).toContain('state="done"');

      const conflict = await app.invoke({ command: "completeTask", args: { id: "task-1" }, sync: { ifState: tok }, traceId: "sq-conf" });
      expect(conflict.exitCode).toBe(4);
      expect(conflict.error?.expected).toBe(tok.split(":")[1]?.split("~")[0] ?? "");

      const badTok = await app.invoke({ command: "completeTask", args: { id: "task-1" }, sync: { ifState: "garbage" }, traceId: "sq-c1" });
      expect(badTok.exitCode === 4 && badTok.error?.code === "INVALID_TOKEN").toBe(true);

      const freshTok = (await app.invoke({ command: "tasks", args: {}, sync: { format: "compact" }, traceId: "sq-f" })).frame?.token ?? "";
      const unbound = await app.invoke({
        command: "completeTask",
        args: { id: "task-1" },
        sync: { ifState: `${freshTok}~aw-99` },
        traceId: "sq-c3",
      });
      expect(unbound.exitCode === 4 && unbound.error?.code === "CAS_CONFLICT").toBe(true);

      const openTok =
        (await app.invoke({ command: "tasks", args: { state: "open" }, sync: { format: "compact" }, traceId: "sq-s1" })).frame?.token ?? "";
      expect(
        (await app.invoke({ command: "completeTask", args: { id: "task-2" }, sync: { ifState: openTok }, traceId: "sq-s2" })).exitCode,
      ).toBe(0);

      const fieldsTok =
        (
          await app.invoke({
            command: "tasks",
            args: {},
            sync: { fields: ["state", "title"], budget: 30, format: "compact" },
            traceId: "sq-s3",
          })
        ).frame?.token ?? "";
      expect(fieldsTok).toContain("~f");
      expect(fieldsTok).not.toContain("~d");
      const okFieldsMut = await app.invoke({
        command: "completeTask",
        args: { id: "task-1" },
        sync: { ifState: fieldsTok },
        traceId: "sq-s4",
      });
      expect(okFieldsMut.outcome).toBe("OK");
      expect(okFieldsMut.exitCode).toBe(0);

      const maskedTok =
        (await app.invoke({ command: "tasks", args: {}, sync: { fields: ["title"], format: "compact" }, traceId: "sq-s5" })).frame?.token ??
        "";
      const maskedMut = await app.invoke({
        command: "completeTask",
        args: { id: "task-2" },
        sync: { ifState: maskedTok },
        traceId: "sq-s6",
      });
      expect(maskedMut.exitCode).toBe(4);
      expect(maskedMut.error?.code).toBe("FIELD_MASKED");
    });
  });
});
