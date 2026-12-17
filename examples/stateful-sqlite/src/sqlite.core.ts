import { Database } from "bun:sqlite";
import { type CodecInstance, type FramePrevInput, computeScope } from "@dyffr/codec";
import {
  type BaselineCache,
  type CryptoProvider,
  type JsonObject,
  PROTOCOL_VERSION,
  type ParsedToken,
  type TransportInvocationInput,
  type TransportInvocationResult,
  ViewSigError,
  encodeBase64Url,
  encodeUtf8,
  fromHex,
  isJsonObject,
  matchesDigestPrefix,
  parseJsonValue,
  toHex,
} from "@dyffr/contracts";
import { assertVisible, decodeFieldsTag, parseToken } from "@dyffr/viewsig";
import type { SqliteTask } from "./sqlite.types";

interface TaskRow {
  readonly id: string;
  readonly title: string;
  readonly state: string;
  readonly updatedAt: string;
}

const SQLITE_AUTHZ = { principal: "local", scope: "sqlite" };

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

function getScopeRev(db: Database, scope: string): number {
  const row = db.query<{ readonly rev: number }, [string]>("SELECT rev FROM scope_revs WHERE scope = ?").get(scope);
  return row?.rev ?? 1;
}

function queryTasksFromDb(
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

type ParsedSince = { readonly error: TransportInvocationResult } | { readonly error?: undefined; readonly token: ParsedToken | null };

function parseSince(input: TransportInvocationInput): ParsedSince {
  if (input.sync.since === undefined) return { token: null };
  try {
    return { token: parseToken(input.sync.since) };
  } catch (err) {
    return {
      error: {
        outcome: "ERROR",
        exitCode: 1,
        error: { code: err instanceof ViewSigError ? err.code : "INVALID_TOKEN", retryable: false, trace_id: input.traceId },
      },
    };
  }
}

function isSameScope(sinceScope: string | null, scope: string): boolean {
  return sinceScope === null || matchesDigestPrefix(sinceScope, scope);
}

function sameScopeBaseline(ring: BaselineCache<SqliteTask>, scope: string, since: ParsedToken | null): readonly SqliteTask[] | null {
  if (since === null || !isSameScope(since.scope, scope)) return null;
  return ring.get(PROTOCOL_VERSION, scope, since.state);
}

function buildPrevInput(since: ParsedToken | null, entities: readonly SqliteTask[] | null): FramePrevInput | null {
  if (since === null || entities === null) return null;
  return { state: since.state, cas: since.cas, entities, viewSig: since.viewSig };
}

function resolveStoredScopeFilter(
  db: Database,
  tokenScope: string | null,
  defaultScope: string,
): { readonly scope: string; readonly stateFilter?: string | undefined } {
  if (tokenScope === null || matchesDigestPrefix(tokenScope, defaultScope)) return { scope: defaultScope };
  const rows = db.query<{ readonly scope: string; readonly filters: string }, []>("SELECT scope, filters FROM scope_filters").all();
  const hit = rows.find((r) => matchesDigestPrefix(tokenScope, r.scope));
  if (hit === undefined) throw new ViewSigError("SCOPE_MISMATCH");
  const parsed = parseJsonValue(hit.filters);
  const obj: JsonObject = parsed !== null && isJsonObject(parsed) ? parsed : {};
  return { scope: hit.scope, stateFilter: typeof obj["state"] === "string" ? obj["state"] : undefined };
}

async function frameTasksSnapshot(
  codec: CodecInstance<SqliteTask>,
  ring: BaselineCache<SqliteTask>,
  input: TransportInvocationInput,
  conn: Database,
  scope: string,
  since: ParsedToken | null,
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
  if (since !== null && isSameScope(since.scope, scope)) {
    const fast = codec.tryFrameUnchanged({ scope, since, currState, currCas: cas, view });
    if (fast !== null) return { outcome: "OK", exitCode: 0, frame: fast, renderEntities: fast.renderEntities };
  }
  const prevEntities = sameScopeBaseline(ring, scope, since);
  ring.put(PROTOCOL_VERSION, scope, currState, snap.tasks);
  const frame = codec.frame({
    scope,
    prev: buildPrevInput(since, prevEntities),
    curr: { state: currState, cas, entities: snap.tasks },
    view,
  });
  return { outcome: "OK", exitCode: 0, frame, renderEntities: frame.renderEntities };
}

function viewFromToken(
  codec: CodecInstance<SqliteTask>,
  tok: ParsedToken | null,
  format: TransportInvocationInput["sync"]["format"],
): {
  readonly fields?: readonly string[] | undefined;
  readonly after?: string | undefined;
  readonly format?: "compact" | "json" | "human" | undefined;
} {
  const fields =
    tok?.viewSig?.fieldsTag !== undefined ? (decodeFieldsTag(codec.policy.knownPaths, tok.viewSig.fieldsTag) ?? undefined) : undefined;
  return {
    fields,
    after: tok?.viewSig?.afterKey,
    format,
  };
}

function completeSqliteTask(
  codec: CodecInstance<SqliteTask>,
  ring: BaselineCache<SqliteTask>,
  input: TransportInvocationInput,
  conn: Database,
): TransportInvocationResult {
  const id = typeof input.args["id"] === "string" ? input.args["id"] : "";
  if (id.length === 0) return { outcome: "ERROR", exitCode: 1, error: { code: "INVALID_ARGS", retryable: false, trace_id: input.traceId } };
  const defaultScope = computeScope(PROTOCOL_VERSION, "tasks", {}, SQLITE_AUTHZ, codec.schemaHash);
  let targetScope = defaultScope;
  let stateFilter: string | undefined;
  let tok: ParsedToken | null = null;
  conn.run("BEGIN IMMEDIATE");
  let inTx = true;
  try {
    if (input.sync.ifState !== undefined) {
      try {
        tok = parseToken(input.sync.ifState);
        const resolved = resolveStoredScopeFilter(conn, tok.scope, defaultScope);
        targetScope = resolved.scope;
        stateFilter = resolved.stateFilter;
        const snapBefore = queryTasksFromDb(conn, targetScope, stateFilter);
        const currCas = `v${String(snapBefore.rev)}`;
        if (tok.cas !== currCas) {
          const prevForConflict = ring.get(PROTOCOL_VERSION, targetScope, tok.state);
          const div = codec.frame({
            scope: targetScope,
            prev: buildPrevInput(tok, prevForConflict),
            curr: { state: codec.hashState(PROTOCOL_VERSION, snapBefore.tasks), cas: currCas, entities: snapBefore.tasks },
            view: viewFromToken(codec, tok, input.sync.format),
          });
          conn.run("ROLLBACK");
          inTx = false;
          return {
            outcome: "CONFLICT",
            exitCode: 4,
            frame: div,
            error: { code: "CAS_CONFLICT", retryable: true, trace_id: input.traceId, expected: tok.cas, actual: currCas },
          };
        }
        if (tok.scope === null && ring.get(PROTOCOL_VERSION, targetScope, tok.state) === null) {
          const beforeState = codec.hashState(PROTOCOL_VERSION, snapBefore.tasks);
          if (!matchesDigestPrefix(tok.state, beforeState)) throw new ViewSigError("SCOPE_MISMATCH");
        }
        if (tok.viewSig !== null) {
          const win = codec.checkWindow({ entities: snapBefore.tasks, viewSig: tok.viewSig, targetKey: id });
          if (win === "missing_bound") throw new ViewSigError("CAS_CONFLICT");
          assertVisible(codec.policy, tok.viewSig, {
            targetKey: id,
            requiredFields: ["state"],
            inWindow: win === "in",
          });
        }
      } catch (err) {
        conn.run("ROLLBACK");
        inTx = false;
        const code = err instanceof ViewSigError ? err.code : "INVALID_TOKEN";
        return { outcome: "CONFLICT", exitCode: 4, error: { code, retryable: code === "CAS_CONFLICT", trace_id: input.traceId } };
      }
    }
    const prevEntities = tok !== null ? ring.get(PROTOCOL_VERSION, targetScope, tok.state) : null;
    const nextRev = getScopeRev(conn, targetScope) + 1;
    conn.run("UPDATE tasks SET state = 'done', updatedAt = ? WHERE id = ?", [`t${String(nextRev)}`, id]);
    conn.run("INSERT OR REPLACE INTO scope_revs (scope, rev) VALUES (?, ?)", [targetScope, nextRev]);
    const snapAfter = queryTasksFromDb(conn, targetScope, stateFilter);
    conn.run("COMMIT");
    inTx = false;
    const currState = codec.hashState(PROTOCOL_VERSION, snapAfter.tasks);
    ring.put(PROTOCOL_VERSION, targetScope, currState, snapAfter.tasks);
    const frame = codec.frame({
      scope: targetScope,
      prev: buildPrevInput(tok, prevEntities),
      curr: { state: currState, cas: `v${String(nextRev)}`, entities: snapAfter.tasks },
      view: viewFromToken(codec, tok, input.sync.format),
    });
    return { outcome: "OK", exitCode: 0, frame, renderEntities: frame.renderEntities };
  } catch (err) {
    if (inTx) conn.run("ROLLBACK");
    throw err;
  }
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
