import { type TransportApp, UnimplementedError } from "@dyffr/viewsig";
import type { McpStdioOptions } from "./mcp.types";

export function serveMcpStdio(_app: TransportApp, _options?: McpStdioOptions): Promise<void> {
  throw new UnimplementedError("serveMcpStdio");
}
