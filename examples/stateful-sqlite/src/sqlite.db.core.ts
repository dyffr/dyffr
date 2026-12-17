import type { Database } from "bun:sqlite";
import type { AuthzIdentity } from "@dyffr/contracts";
import type { SqliteTask } from "./sqlite.types";

interface TaskRow {
  readonly id: string;
  readonly title: string;
  readonly state: string;
  readonly updatedAt: string;
}

export const SQLITE_AUTHZ: AuthzIdentity = { principal: "local", scope: "sqlite" };

export function getScopeRev(db: Database, scope: string): number {
  const row = db.query<{ readonly rev: number }, [string]>("SELECT rev FROM scope_revs WHERE scope = ?").get(scope);
  return row?.rev ?? 1;
}

export function queryTasksFromDb(
  db: Database,
  scope: string,
  stateFilter?: string,
): { readonly rev: number; readonly tasks: readonly SqliteTask[] } {
  const rev = getScopeRev(db, scope);
  const rows =
    stateFilter !== undefined
      ? db.query<TaskRow, [string]>("SELECT id, title, state, updatedAt FROM tasks WHERE state = ? ORDER BY id ASC").all(stateFilter)
      : db.query<TaskRow, []>("SELECT id, title, state, updatedAt FROM tasks ORDER BY id ASC").all();
  const tasks: SqliteTask[] = rows.map((r) => ({
    id: r.id,
    title: r.title,
    state: r.state === "done" ? "done" : "open",
    updatedAt: r.updatedAt,
  }));
  return { rev, tasks };
}
