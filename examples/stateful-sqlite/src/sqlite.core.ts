import { Database } from "bun:sqlite";
import { type CodecInstance, type FramePrevInput, computeScope } from "@dyffr/codec";
import {
  type BaselineCache,
  PROTOCOL_VERSION,
  type ParsedToken,
  type TransportInvocationInput,
  type TransportInvocationResult,
  ViewSigError,
  encodeBase64Url,
  encodeUtf8,
  matchesDigestPrefix,
} from "@dyffr/contracts";
import { assertVisible, parseToken } from "@dyffr/viewsig";
import type { SqliteTask } from "./sqlite.types";

interface TaskRow {
  readonly id: string;
  readonly title: string;
  readonly state: string;
  readonly updatedAt: string;
}

const SQLITE_AUTHZ = { principal: "local", scope: "sqlite" };
const SQLITE_HMAC_KEY: Uint8Array = crypto.getRandomValues(new Uint8Array(32));

export function sqliteHmac(value: string, fieldPath?: string): string {
  const digest = new Bun.CryptoHasher("sha256", SQLITE_HMAC_KEY).update(encodeUtf8(`dyffr:v1:${fieldPath ?? ""}\0${value}`)).digest();
  return `hmac:${encodeBase64Url(digest.subarray(0, 16))}`;
}

export function openSqliteTasksDb(dbPath: string): Database {
  const db = new Database(dbPath);
  db.run("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v INTEGER NOT NULL)");
  db.run("CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, title TEXT NOT NULL, state TEXT NOT NULL, updatedAt TEXT NOT NULL)");
  db.run("INSERT OR IGNORE INTO meta (k, v) VALUES ('tx_rev', 1)");
  db.run("INSERT OR IGNORE INTO tasks (id, title, state, updatedAt) VALUES ('task-1', 'index-cache', 'open', 't1')");
  db.run("INSERT OR IGNORE INTO tasks (id, title, state, updatedAt) VALUES ('task-2', 'ship-release', 'done', 't1')");
  return db;
}

function queryTasksFromDb(db: Database, stateFilter?: string): { readonly rev: number; readonly tasks: readonly SqliteTask[] } {
  const meta = db.query<{ readonly v: number }, []>("SELECT v FROM meta WHERE k = 'tx_rev'").get();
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
  return { rev: meta?.v ?? 1, tasks };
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

async function frameTasksSnapshot(
  codec: CodecInstance<SqliteTask>,
  ring: BaselineCache<SqliteTask>,
  input: TransportInvocationInput,
  conn: Database,
  scope: string,
  since: ParsedToken | null,
  stateFilter: string | undefined,
): Promise<TransportInvocationResult> {
  const snap = queryTasksFromDb(conn, stateFilter);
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

function completeSqliteTask(
  codec: CodecInstance<SqliteTask>,
  ring: BaselineCache<SqliteTask>,
  input: TransportInvocationInput,
  conn: Database,
): TransportInvocationResult {
  const id = typeof input.args["id"] === "string" ? input.args["id"] : "";
  if (id.length === 0) return { outcome: "ERROR", exitCode: 1, error: { code: "INVALID_ARGS", retryable: false, trace_id: input.traceId } };
  const expectedScope = computeScope(PROTOCOL_VERSION, "tasks", {}, SQLITE_AUTHZ, codec.schemaHash);
  const snapBefore = queryTasksFromDb(conn);
  const currCas = `v${String(snapBefore.rev)}`;
  if (input.sync.ifState !== undefined) {
    try {
      const tok = parseToken(input.sync.ifState);
      if (tok.scope !== null && !matchesDigestPrefix(tok.scope, expectedScope)) throw new ViewSigError("SCOPE_MISMATCH");
      if (tok.cas !== currCas) {
        const div = codec.frame({
          scope: expectedScope,
          prev: null,
          curr: { state: codec.hashState(PROTOCOL_VERSION, snapBefore.tasks), cas: currCas, entities: snapBefore.tasks },
          view: { format: input.sync.format },
        });
        return {
          outcome: "CONFLICT",
          exitCode: 4,
          frame: div,
          error: { code: "CAS_CONFLICT", retryable: true, trace_id: input.traceId, expected: tok.cas, actual: currCas },
        };
      }
      if (tok.viewSig !== null) {
        assertVisible(codec.policy, tok.viewSig, {
          targetKey: id,
          inWindow: codec.checkWindow({ entities: snapBefore.tasks, viewSig: tok.viewSig, targetKey: id }) === "in",
        });
      }
    } catch (err) {
      const code = err instanceof ViewSigError ? err.code : "INVALID_TOKEN";
      return { outcome: "CONFLICT", exitCode: 4, error: { code, retryable: code === "CAS_CONFLICT", trace_id: input.traceId } };
    }
  }
  const nextRev = snapBefore.rev + 1;
  conn.run("UPDATE tasks SET state = 'done', updatedAt = ? WHERE id = ?", [`t${String(nextRev)}`, id]);
  conn.run("UPDATE meta SET v = ? WHERE k = 'tx_rev'", [nextRev]);
  const snapAfter = queryTasksFromDb(conn);
  const currState = codec.hashState(PROTOCOL_VERSION, snapAfter.tasks);
  ring.put(PROTOCOL_VERSION, expectedScope, currState, snapAfter.tasks);
  const frame = codec.frame({
    scope: expectedScope,
    prev: null,
    curr: { state: currState, cas: `v${String(nextRev)}`, entities: snapAfter.tasks },
    view: { format: input.sync.format },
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
