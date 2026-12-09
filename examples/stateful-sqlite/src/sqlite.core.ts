import { Database } from "bun:sqlite";
import { type CodecInstance, type FramePrevInput, computeScope } from "@dyffr/codec";
import {
  type BaselineCache,
  PROTOCOL_VERSION,
  type ParsedToken,
  type TransportInvocationInput,
  type TransportInvocationResult,
  ViewSigError,
  blake3Digest,
  encodeBase64Url,
  encodeUtf8,
} from "@dyffr/contracts";
import { matchesDigestPrefix, parseToken } from "@dyffr/viewsig";
import type { SqliteTask } from "./sqlite.types";

interface TaskRow {
  readonly id: string;
  readonly title: string;
  readonly state: string;
  readonly updatedAt: string;
}

const SQLITE_AUTHZ = { principal: "local", scope: "sqlite" };

export function sqliteHmac(value: string): string {
  return `hmac:${encodeBase64Url(blake3Digest(encodeUtf8(`dyffr:sqlite:v1:${value}`), 16))}`;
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

export async function sqliteInvoke(
  codec: CodecInstance<SqliteTask>,
  ring: BaselineCache<SqliteTask>,
  input: TransportInvocationInput,
  db?: Database,
): Promise<TransportInvocationResult> {
  if (input.command !== "tasks") {
    return { outcome: "ERROR", exitCode: 1, error: { code: "UNKNOWN_COMMAND", retryable: false, trace_id: input.traceId } };
  }
  const conn = db ?? openSqliteTasksDb(":memory:");
  const stateFilter = typeof input.args["state"] === "string" ? input.args["state"] : undefined;
  const canonicalFilters = stateFilter !== undefined ? { state: stateFilter } : {};
  const scope = computeScope(PROTOCOL_VERSION, "tasks", canonicalFilters, SQLITE_AUTHZ, codec.schemaHash);
  const since = parseSince(input);
  if (since.error !== undefined) return since.error;
  return frameTasksSnapshot(codec, ring, input, conn, scope, since.token, stateFilter);
}
