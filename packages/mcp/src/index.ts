import { type TransportApp, UnimplementedError } from "@dyffr/viewsig";

export interface ServeMcpOptions {
  readonly transport?: "stdio" | "http" | undefined;
  readonly port?: number | undefined;
  readonly hostname?: string | undefined;
  readonly path?: string | undefined;
  readonly authHeader?: string | undefined;
}

export function serveMcp(_app: TransportApp, _options?: ServeMcpOptions): Promise<void> {
  throw new UnimplementedError("serveMcp");
}

export { createMcpClientProxy, type McpClientProxy, type McpClientProxyOptions } from "./client-proxy";
export { type McpHttpOptions, type McpHttpServerHandle, serveMcpHttp } from "./http";
export {
  formatProgressNotification,
  mapOutcomeToMcp,
  type McpProgressNotification,
  type McpTextContent,
  type McpToolCallMeta,
  type McpToolCallResult,
} from "./mapper";
export {
  buildMcpTools,
  type ExtractedMcpArgs,
  extractSyncArgs,
  type McpSyncInput,
  type McpToolDefinition,
} from "./schema";
export { type McpStdioOptions, serveMcpStdio } from "./stdio";
