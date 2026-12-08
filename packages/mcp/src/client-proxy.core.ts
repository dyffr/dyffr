import { UnimplementedError } from "@dyffr/contracts";
import type { McpClientProxy, McpClientProxyOptions } from "./mcp.types";

export function createMcpClientProxyCore(_options: McpClientProxyOptions): McpClientProxy {
  throw new UnimplementedError("createMcpClientProxy");
}
