import { Database } from "bun:sqlite";
import { type CodecInstance, computeScope } from "@dyffr/codec";
import {
  type BaselineCache,
  type CryptoProvider,
  PROTOCOL_VERSION,
  type ParsedToken,
  type TransportInvocationInput,
  type TransportInvocationResult,
  encodeBase64Url,
  encodeUtf8,
  fromHex,
  toHex,
} from "@dyffr/contracts";
import { SQLITE_AUTHZ, queryTasksFromDb } from "./sqlite.db.core";
import { completeSqliteTask } from "./sqlite.mutate.core";
import { buildPrevInput, isSameScope, parseSince, sameScopeBaseline } from "./sqlite.sync.core";
import type { SqliteTask } from "./sqlite.types";

export function createSqliteCrypto(db: Database): CryptoProvider {
  let row = db.query<{ readonly v: string }, []>("SELECT v FROM meta WHERE k = 'hmac_key'").get();
  let key = row !== null ? fromHex(row.v) : null;
  if (key === null || key.length !== 32) {
    const generated = crypto.getRandomValues(new Uint8Array(32));
    db.run("INSERT OR IGNORE INTO meta (k, v) VALUES ('hmac_key', ?)", [toHex(generated)]);
    row = db.query<{ readonly v: string }, []>("SELECT v FROM meta WHERE k = 'hmac_key'").get();
    key = row !== null ? fromHex(row.v) : generated;
  }
  const stableKey: Uint8Array = key ?? crypto.getRandomValues(new Uint8Array(32));
  return {
    hmac: (value: string, fieldPath?: string): string => {
      const digest = new Bun.CryptoHasher("sha256", stableKey).update(encodeUtf8(`dyffr:v1:${fieldPath ?? ""}\0${value}`)).digest();
      return `hmac:${encodeBase64Url(digest.subarray(0, 16))}`;
    },
  };
}

export function openSqliteTasksDb(dbPath: string): Database {
  const db = new Database(dbPath);
  db.run("PRAGMA busy_timeout = 5000");
  if (dbPath !== ":memory:") db.run("PRAGMA journal_mode = WAL");
  db.run("BEGIN IMMEDIATE");
  try {
    db.run("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)");
    db.run("CREATE TABLE IF NOT EXISTS scope_revs (scope TEXT PRIMARY KEY, rev INTEGER NOT NULL)");
    db.run("CREATE TABLE IF NOT EXISTS scope_filters (scope TEXT PRIMARY KEY, filters TEXT NOT NULL)");
    db.run("CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, state TEXT NOT NULL, updatedAt TEXT NOT NULL)");
    db.run("INSERT OR IGNORE INTO tasks (id, title, state, updatedAt) VALUES ('task-1', 'index-cache', 'open', 't1')");
    db.run("INSERT OR IGNORE INTO tasks (id, title, state, updatedAt) VALUES ('task-2', 'ship-release', 'done', 't1')");
    db.run("COMMIT");
  } catch (err) {
    db.run("ROLLBACK");
    throw err;
  }
  return db;
}

async function frameTasksSnapshot(
  codec: CodecInstance<SqliteTask>,
  ring: BaselineCache<SqliteTask>,
  input: TransportInvocationInput,
  conn: Database,
  scope: string,
  token: ParsedToken | null,
  stateFilter: string | undefined,
): Promise<TransportInvocationResult> {
  conn.run("INSERT OR IGNORE INTO scope_filters (scope, filters) VALUES (?, ?)", [
    scope,
    JSON.stringify(stateFilter !== undefined ? { state: stateFilter } : {}),
  ]);
  const snap = queryTasksFromDb(conn, scope, stateFilter);
  const currState = codec.hashState(PROTOCOL_VERSION, snap.tasks);
  const cas = `v${String(snap.rev)}`;
  const view = { fields: input.sync.fields, budget: input.sync.budget, after: input.sync.after, format: input.sync.format };
  if (token !== null && isSameScope(token.scope, scope)) {
    const fast = codec.tryFrameUnchanged({ scope, since: token, currState, currCas: cas, view });
    if (fast !== null) return { outcome: "OK", exitCode: 0, frame: fast, renderEntities: fast.renderEntities };
  }
  const prevEntities = sameScopeBaseline(ring, scope, token);
  ring.put(PROTOCOL_VERSION, scope, currState, snap.tasks);
  const frame = codec.frame({
    scope,
    prev: buildPrevInput(token, prevEntities),
    curr: { state: currState, cas, entities: snap.tasks },
    view,
  });
  return { outcome: "OK", exitCode: 0, frame, renderEntities: frame.renderEntities };
}

export async function sqliteInvoke(
  codec: CodecInstance<SqliteTask>,
  ring: BaselineCache<SqliteTask>,
  input: TransportInvocationInput,
  db?: Database,
): Promise<TransportInvocationResult> {
  const conn = db ?? openSqliteTasksDb(":memory:");
  if (input.command === "completeTask") return completeSqliteTask(codec, ring, input, conn);
  if (input.command !== "tasks") {
    return { outcome: "ERROR", exitCode: 1, error: { code: "UNKNOWN_COMMAND", retryable: false, trace_id: input.traceId } };
  }
  const stateFilter = typeof input.args["state"] === "string" ? input.args["state"] : undefined;
  const canonicalFilters = stateFilter !== undefined ? { state: stateFilter } : {};
  const scope = computeScope(PROTOCOL_VERSION, "tasks", canonicalFilters, SQLITE_AUTHZ, codec.schemaHash);
  const since = parseSince(input);
  if (since.error !== undefined) return since.error;
  return frameTasksSnapshot(codec, ring, input, conn, scope, since.token, stateFilter);
}
