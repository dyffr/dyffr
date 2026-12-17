import type { JsonObject, TransportApp, TransportCapabilities, TransportInvocationResult, TransportProgressEvent } from "@dyffr/contracts";
import { createMcpClientProxyCore } from "./client-proxy.core";
import { runWithEnvScopeCore, scopedEnvCore } from "./env-scope.core";
import { serveMcpHttpCore } from "./http.core";
import {
  formatLogNotificationCore,
  formatProgressNotificationCore,
  formatResourceUpdatedNotificationCore,
  mapOutcomeToMcpCore,
} from "./mapper.core";
import { serveMcpCore } from "./mcp.core";
import type {
  ExtractedMcpArgs,
  McpClientProxy,
  McpClientProxyOptions,
  McpHttpOptions,
  McpHttpServerHandle,
  McpLogNotification,
  McpProgressNotification,
  McpResourceUpdatedNotification,
  McpStdioOptions,
  McpToolCallResult,
  McpToolDefinition,
  McpTransportArgs,
  McpTransportDeps,
  ServeMcpOptions,
} from "./mcp.types";
import { parseMcpTransportArgsCore } from "./rpc.core";
import { buildMcpToolsCore, extractSyncArgsCore } from "./schema.core";
import { serveMcpStdioCore } from "./stdio.core";

function transportDeps(): McpTransportDeps {
  return {
    buildTools: buildMcpToolsCore,
    extractSync: extractSyncArgsCore,
    mapOutcome: mapOutcomeToMcpCore,
    formatProgress: formatProgressNotificationCore,
    formatLog: formatLogNotificationCore,
  };
}

export function createMcpClientProxy(options: McpClientProxyOptions): McpClientProxy {
  return createMcpClientProxyCore(options);
}

export function serveMcpHttp(app: TransportApp, options?: McpHttpOptions): Promise<McpHttpServerHandle> {
  return serveMcpHttpCore(app, options, transportDeps());
}

export function mapOutcomeToMcp(result: TransportInvocationResult): McpToolCallResult {
  return mapOutcomeToMcpCore(result);
}

export function formatProgressNotification(progressToken: string | number, event: TransportProgressEvent): McpProgressNotification {
  return formatProgressNotificationCore(progressToken, event);
}

export function formatLogNotification(level: "debug" | "info" | "warning" | "error", data: string, logger?: string): McpLogNotification {
  return formatLogNotificationCore(level, data, logger);
}

export function formatResourceUpdatedNotification(uri: string): McpResourceUpdatedNotification {
  return formatResourceUpdatedNotificationCore(uri);
}

export function buildMcpTools(app: TransportApp): readonly McpToolDefinition[] {
  return buildMcpToolsCore(app);
}

export function extractSyncArgs(
  rawArgs: JsonObject,
  capabilities: TransportCapabilities,
  commandKind?: "query" | "mutate" | null,
): ExtractedMcpArgs {
  return extractSyncArgsCore(rawArgs, capabilities, commandKind);
}

export function serveMcpStdio(app: TransportApp, options?: McpStdioOptions): Promise<void> {
  return serveMcpStdioCore(app, options, transportDeps());
}

export function serveMcp(app: TransportApp, options?: ServeMcpOptions): Promise<McpHttpServerHandle | undefined> {
  return serveMcpCore(app, options, {
    serveStdio: (target: TransportApp, opts?: McpStdioOptions) => serveMcpStdioCore(target, opts, transportDeps()),
    serveHttp: (target: TransportApp, opts?: McpHttpOptions) => serveMcpHttpCore(target, opts, transportDeps()),
  });
}

export function parseMcpTransportArgs(argv: readonly string[], toolName: string): McpTransportArgs {
  return parseMcpTransportArgsCore(argv, toolName);
}

export function runWithEnvScope<T>(overrides: Readonly<Record<string, string | undefined>>, fn: () => Promise<T>): Promise<T> {
  return runWithEnvScopeCore(overrides, fn);
}

export function scopedEnv(key: string): string | undefined {
  return scopedEnvCore(key);
}
