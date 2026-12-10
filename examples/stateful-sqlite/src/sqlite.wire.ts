import { type MemoryBaselineRing, bindEntityPolicy, createCodec, createMemoryBaselineRing } from "@dyffr/codec";
import { PROTOCOL_VERSION, type TransportApp, type TransportInvocationInput, type TransportInvocationResult } from "@dyffr/contracts";
import { openSqliteTasksDb, sqliteHmac, sqliteInvoke } from "./sqlite.core";
import type { SqliteTask } from "./sqlite.types";

const TaskPolicy = bindEntityPolicy<SqliteTask>("Task", {
  key: "id",
  volatile: ["updatedAt"],
});

export function createStatefulSqliteApp(dbPath = ":memory:"): TransportApp {
  const codec = createCodec(TaskPolicy, {
    crypto: { hmac: sqliteHmac },
  });
  const ring: MemoryBaselineRing<SqliteTask> = createMemoryBaselineRing<SqliteTask>({ maxEntriesPerScope: 8 });
  const db = openSqliteTasksDb(dbPath);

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
