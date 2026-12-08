import { MemoryBaselineRing, bindEntityPolicy, createCodec } from "@dyffr/codec";
import type { TransportApp, TransportInvocationInput, TransportInvocationResult } from "@dyffr/viewsig";
import { sqliteHmac, sqliteInvoke } from "./sqlite.core";
import type { SqliteTask } from "./sqlite.types";

const TaskPolicy = bindEntityPolicy<SqliteTask>("Task", {
  key: "id",
  volatile: ["updatedAt"],
});

export function createStatefulSqliteApp(_dbPath = ":memory:"): TransportApp {
  const codec = createCodec(TaskPolicy, {
    crypto: { hmac: sqliteHmac },
  });
  const ring = new MemoryBaselineRing<SqliteTask>({ maxEntriesPerScope: 8 });

  return {
    name: "stateful-sqlite",
    version: 1,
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
    ],
    invoke: (input: TransportInvocationInput): Promise<TransportInvocationResult> =>
      sqliteInvoke(codec.policy.name, ring.maxEntriesPerScope, input),
  };
}

export const sqliteApp: TransportApp = createStatefulSqliteApp();
