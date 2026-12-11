import { serveCli } from "@dyffr/cli";
import { serveMcp } from "@dyffr/mcp";
import { shopApp } from "./shop.wire";

type McpTransportArgs =
  | { readonly mode: "stdio" }
  | { readonly mode: "http"; readonly port: number }
  | { readonly mode: "invalid"; readonly hint: string };

function parseMcpTransportArgs(argv: readonly string[]): McpTransportArgs {
  let http = false;
  let port: number | null = null;
  // Skip the "mcp" subcommand itself, wherever it sits in argv (compiled
  // binaries and `bun run` place it differently).
  const mcpIdx = argv.indexOf("mcp");
  const start = mcpIdx >= 0 ? mcpIdx + 1 : 2;
  for (let i = start; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--http") {
      http = true;
      continue;
    }
    if (arg === "--port") {
      const raw = argv[i + 1];
      const parsed = raw !== undefined ? Number(raw) : Number.NaN;
      if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
        return { mode: "invalid", hint: "usage: shop mcp [--http --port <1-65535>] (--port needs an integer 1-65535)" };
      }
      port = parsed;
      i++;
      continue;
    }
    return { mode: "invalid", hint: `usage: shop mcp [--http --port <1-65535>] (unknown flag "${arg}")` };
  }
  if (http) return { mode: "http", port: port ?? 0 };
  if (port !== null) return { mode: "invalid", hint: "usage: shop mcp [--http --port <1-65535>] (--port requires --http)" };
  return { mode: "stdio" };
}

if (import.meta.main) {
  if (process.argv[2] === "mcp") {
    const transport = parseMcpTransportArgs(process.argv);
    if (transport.mode === "invalid") {
      process.stderr.write(`${JSON.stringify({ code: "INVALID_FLAG", retryable: false, hint: transport.hint })}\n`);
      process.exit(1);
    }
    if (transport.mode === "http") {
      const handle = await serveMcp(shopApp, { transport: "http", port: transport.port });
      if (handle !== undefined) {
        process.stdout.write(`${JSON.stringify({ listening: handle.url })}\n`);
      }
      await new Promise(() => {});
    }
    await serveMcp(shopApp);
  } else {
    process.exit(await serveCli(shopApp));
  }
}
