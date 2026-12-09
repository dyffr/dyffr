import { type TransportApp, UnimplementedError } from "@dyffr/contracts";
import type { McpHttpOptions, McpHttpServerHandle } from "./mcp.types";

export function serveMcpHttpCore(_app: TransportApp, _options?: McpHttpOptions): Promise<McpHttpServerHandle> {
  throw new UnimplementedError("serveMcpHttp");
}
