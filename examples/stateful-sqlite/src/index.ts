import { serveCli } from "@dyffr/cli";
import { parseMcpTransportArgs, serveMcp } from "@dyffr/mcp";
import { createStatefulSqliteApp } from "./sqlite.wire";

if (import.meta.main) {
  const app = createStatefulSqliteApp();
  if (process.argv[2] === "mcp") {
    const transport = parseMcpTransportArgs(process.argv, "stateful-sqlite");
    if (transport.mode === "invalid") {
      process.stderr.write(`${JSON.stringify({ code: "INVALID_FLAG", retryable: false, hint: transport.hint })}\n`);
      process.exit(1);
    }
    if (transport.mode === "http") {
      const handle = await serveMcp(app, { transport: "http", port: transport.port });
      if (handle !== undefined) process.stdout.write(`${JSON.stringify({ listening: handle.url })}\n`);
      await new Promise(() => {});
    }
    await serveMcp(app);
  } else {
    process.exit(await serveCli(app));
  }
}
