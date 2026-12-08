import { serveCli } from "@dyffr/cli";
import { serveMcp } from "@dyffr/mcp";
import { createStatefulSqliteApp, sqliteApp } from "./sqlite.wiring";

export type { SqliteTask } from "./sqlite.types";
export { createStatefulSqliteApp, sqliteApp };

if (import.meta.main) {
  if (process.argv[2] === "mcp") await serveMcp(sqliteApp);
  else process.exit(await serveCli(sqliteApp));
}
