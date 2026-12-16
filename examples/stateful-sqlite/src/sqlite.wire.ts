import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { type MemoryBaselineRing, bindEntityPolicy, createCodec, createMemoryBaselineRing } from "@dyffr/codec";
import { PROTOCOL_VERSION, type TransportApp, type TransportInvocationInput, type TransportInvocationResult } from "@dyffr/contracts";
import { scopedEnv } from "@dyffr/mcp";
import { createSqliteCrypto, openSqliteTasksDb, sqliteInvoke } from "./sqlite.core";
import type { SqliteTask } from "./sqlite.types";

const TaskPolicy = bindEntityPolicy<SqliteTask>(
  "Task",
  {
    key: "id",
    volatile: ["updatedAt"],
  },
  ["id", "title", "state", "updatedAt"],
);

function resolveDefaultSqlitePath(): string {
  const explicit = process.env["DYFFR_SQLITE_DB"];
  if (explicit !== undefined && explicit.length > 0) return explicit;
  const qaDb = scopedEnv("DYFFR_QA_DB");
  if (qaDb !== undefined && qaDb.length > 0) return join(qaDb, "stateful-sqlite.db");
  const stateHome = process.env["XDG_STATE_HOME"] ?? join(homedir(), ".local", "state");
  return join(stateHome, "stateful-sqlite", "tasks.db");
}

export function createStatefulSqliteApp(dbPath?: string): TransportApp {
  const targetPath = dbPath ?? resolveDefaultSqlitePath();
  if (targetPath !== ":memory:") {
    mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 });
  }
  const db = openSqliteTasksDb(targetPath);
  const codec = createCodec(TaskPolicy, {
    crypto: createSqliteCrypto(db),
  });
  const ring: MemoryBaselineRing<SqliteTask> = createMemoryBaselineRing<SqliteTask>({ maxEntriesPerScope: 8 });

  return {
    name: "stateful-sqlite",
    version: PROTOCOL_VERSION,
    capabilities: { baseline: true, merkle: false, wal: false, gate: false },
    commands: [
      {
        name: "tasks",
        kind: "query",
        inputSchema: {
          type: "object",
          properties: {
            state: { type: "string", enum: ["open", "done"] },
          },
        },
        requireOpId: false,
        argKeys: ["state"],
      },
      {
        name: "completeTask",
        kind: "mutate",
        inputSchema: {
          type: "object",
          properties: {
            id: { type: "string" },
          },
          required: ["id"],
        },
        requireOpId: false,
        argKeys: ["id"],
      },
    ],
    invoke: (input: TransportInvocationInput): Promise<TransportInvocationResult> => sqliteInvoke(codec, ring, input, db),
  };
}
