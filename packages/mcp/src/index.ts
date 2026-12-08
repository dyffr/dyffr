import { type TransportApp, UnimplementedError } from "@dyffr/viewsig";

export interface ServeMcpOptions {
  readonly transport?: "stdio" | "http" | undefined;
  readonly port?: number | undefined;
  readonly hostname?: string | undefined;
  readonly path?: string | undefined;
  readonly authHeader?: string | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
}

export function serveMcp(_app: TransportApp, _options?: ServeMcpOptions): Promise<void> {
  throw new UnimplementedError("serveMcp");
}

export { createMcpClientProxy, type McpClientProxy, type McpClientProxyOptions } from "./client-proxy";
export { type McpHttpOptions, type McpHttpServerHandle, serveMcpHttp } from "./http";
export {
  formatLogNotification,
  formatProgressNotification,
  formatResourceUpdatedNotification,
  mapOutcomeToMcp,
  type McpLogNotification,
  type McpProgressNotification,
  type McpResourceUpdatedNotification,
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
