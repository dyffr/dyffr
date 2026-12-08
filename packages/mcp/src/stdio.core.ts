import { type TransportApp, UnimplementedError } from "@dyffr/viewsig";
import type { McpStdioOptions } from "./mcp.types";

export function serveMcpStdioCore(_app: TransportApp, _options?: McpStdioOptions): Promise<void> {
  throw new UnimplementedError("serveMcpStdio");
}
