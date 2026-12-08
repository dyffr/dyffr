import { UnimplementedError } from "@dyffr/viewsig";
import type { McpClientProxy, McpClientProxyOptions } from "./mcp.types";

export function createMcpClientProxy(_options: McpClientProxyOptions): McpClientProxy {
  throw new UnimplementedError("createMcpClientProxy");
}
