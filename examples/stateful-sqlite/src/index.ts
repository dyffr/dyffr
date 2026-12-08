import { serveCli } from "@dyffr/cli";
import { MemoryBaselineRing, UnimplementedError, bindEntityPolicy, createCodec } from "@dyffr/codec";
import { serveMcp } from "@dyffr/mcp";
import type { TransportApp, TransportInvocationInput, TransportInvocationResult } from "@dyffr/viewsig";

export type SqliteTask = {
  readonly id: string;
  readonly title: string;
  readonly state: "open" | "done";
  readonly updatedAt: string;
};

const TaskPolicy = bindEntityPolicy<SqliteTask>("Task", {
  key: "id",
  volatile: ["updatedAt"],
});

export function createStatefulSqliteApp(_dbPath = ":memory:"): TransportApp {
  const codec = createCodec(TaskPolicy, {
    crypto: {
      hmac: (_value: string): string => {
        throw new UnimplementedError("stateful-sqlite.hmac");
      },
    },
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
    invoke: (_input: TransportInvocationInput): Promise<TransportInvocationResult> => {
      throw new UnimplementedError(`stateful-sqlite.invoke(${codec.policy.name}:${ring.maxEntriesPerScope})`);
    },
  };
}

export const sqliteApp: TransportApp = createStatefulSqliteApp();

if (import.meta.main) {
  if (process.argv[2] === "mcp") await serveMcp(sqliteApp);
  else process.exit(await serveCli(sqliteApp));
}
