import { serveCli } from "@dyffr/cli";
import { serveMcp } from "@dyffr/mcp";
import { createStatefulSqliteApp } from "./sqlite.wire";

if (import.meta.main) {
  const app = createStatefulSqliteApp();
  if (process.argv[2] === "mcp") {
    await serveMcp(app);
  } else {
    process.exit(await serveCli(app));
  }
}
