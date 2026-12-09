import type { TransportApp } from "@dyffr/contracts";
import type { McpHttpOptions, McpHttpServerHandle, McpStdioOptions, ServeMcpOptions } from "./mcp.types";

export async function serveMcpCore(
  app: TransportApp,
  options: ServeMcpOptions | undefined,
  deps: {
    readonly serveStdio: (app: TransportApp, opts?: McpStdioOptions) => Promise<void>;
    readonly serveHttp: (app: TransportApp, opts?: McpHttpOptions) => Promise<McpHttpServerHandle>;
  },
): Promise<void> {
  const mode = options?.transport ?? (options?.port !== undefined ? "http" : "stdio");
  if (mode === "http") {
    await deps.serveHttp(app, { port: options?.port, hostname: options?.hostname, path: options?.path });
    return;
  }
  await deps.serveStdio(app, { authHeader: options?.authHeader, headers: options?.headers });
}
