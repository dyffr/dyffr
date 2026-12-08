import { UnimplementedError } from "@dyffr/viewsig";
import type { McpClientProxy, McpClientProxyOptions } from "./mcp.types";

export function createMcpClientProxyCore(_options: McpClientProxyOptions): McpClientProxy {
  throw new UnimplementedError("createMcpClientProxy");
}
