import type { Database } from "bun:sqlite";
import { type CodecInstance, computeScope } from "@dyffr/codec";
import {
  type BaselineCache,
  type JsonObject,
  PROTOCOL_VERSION,
  type ParsedToken,
  type TransportInvocationInput,
  type TransportInvocationResult,
  ViewSigError,
  isJsonObject,
  matchesDigestPrefix,
  parseJsonValue,
} from "@dyffr/contracts";
import { assertVisible, parseToken } from "@dyffr/viewsig";
import { SQLITE_AUTHZ, getScopeRev, queryTasksFromDb } from "./sqlite.db.core";
import { buildPrevInput, viewFromToken } from "./sqlite.sync.core";
import type { SqliteTask } from "./sqlite.types";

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

type IfStateCheck =
  | { readonly conflict: TransportInvocationResult }
  | { readonly tok: ParsedToken; readonly targetScope: string; readonly stateFilter: string | undefined };

function checkIfState(
  codec: CodecInstance<SqliteTask>,
  ring: BaselineCache<SqliteTask>,
  input: TransportInvocationInput,
  conn: Database,
  id: string,
  defaultScope: string,
  ifState: string,
): IfStateCheck {
  try {
    const tok = parseToken(ifState);
    const resolved = resolveStoredScopeFilter(conn, tok.scope, defaultScope);
    const snapBefore = queryTasksFromDb(conn, resolved.scope, resolved.stateFilter);
    const currCas = `v${String(snapBefore.rev)}`;
    if (tok.cas !== currCas) {
      const prevForConflict = ring.get(PROTOCOL_VERSION, resolved.scope, tok.state);
      const div = codec.frame({
        scope: resolved.scope,
        prev: buildPrevInput(tok, prevForConflict),
        curr: { state: codec.hashState(PROTOCOL_VERSION, snapBefore.tasks), cas: currCas, entities: snapBefore.tasks },
        view: viewFromToken(codec, tok, input.sync.format),
      });
      conn.run("ROLLBACK");
      return {
        conflict: {
          outcome: "CONFLICT",
          exitCode: 4,
          frame: div,
          error: { code: "CAS_CONFLICT", retryable: true, trace_id: input.traceId, expected: tok.cas, actual: currCas },
        },
      };
    }
    if (tok.scope === null && ring.get(PROTOCOL_VERSION, resolved.scope, tok.state) === null) {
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
    return { tok, targetScope: resolved.scope, stateFilter: resolved.stateFilter };
  } catch (err) {
    conn.run("ROLLBACK");
    const code = err instanceof ViewSigError ? err.code : "INVALID_TOKEN";
    return { conflict: { outcome: "CONFLICT", exitCode: 4, error: { code, retryable: code === "CAS_CONFLICT", trace_id: input.traceId } } };
  }
}

export function completeSqliteTask(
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
      const checked = checkIfState(codec, ring, input, conn, id, defaultScope, input.sync.ifState);
      if ("conflict" in checked) {
        inTx = false;
        return checked.conflict;
      }
      tok = checked.tok;
      targetScope = checked.targetScope;
      stateFilter = checked.stateFilter;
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
