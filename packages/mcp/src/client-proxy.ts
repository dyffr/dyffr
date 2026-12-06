import { type AxisFlags, type JsonObject, type ProtocolVersion, UnimplementedError } from "@dyffr/viewsig";
import type { McpToolCallResult } from "./mapper";

export interface McpClientProxyOptions {
  readonly keyField?: string | undefined;
  readonly protocolVer?: ProtocolVersion | undefined;
  readonly callTool: (name: string, args: JsonObject) => Promise<McpToolCallResult>;
}

export interface McpClientProxy {
  call(name: string, args: JsonObject, sync?: AxisFlags): Promise<McpToolCallResult>;
  resetCache(): void;
}

export function createMcpClientProxy(_options: McpClientProxyOptions): McpClientProxy {
  throw new UnimplementedError("createMcpClientProxy");
}
