import { serveCli } from "@dyffr/cli";
import { serveMcp } from "@dyffr/mcp";
import { sqliteApp } from "./sqlite.wire";

export type { SqliteTask } from "./sqlite.types";
export { createStatefulSqliteApp, sqliteApp } from "./sqlite.wire";

if (import.meta.main) {
  if (process.argv[2] === "mcp") await serveMcp(sqliteApp);
  else process.exit(await serveCli(sqliteApp));
}
