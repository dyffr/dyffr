import { type JsonObject, type TransportApp, type TransportCapabilities, UnimplementedError } from "@dyffr/viewsig";
import type { ExtractedMcpArgs, McpToolDefinition } from "./mcp.types";

export function buildMcpTools(_app: TransportApp): readonly McpToolDefinition[] {
  throw new UnimplementedError("buildMcpTools");
}

export function extractSyncArgs(_rawArgs: JsonObject, _capabilities: TransportCapabilities): ExtractedMcpArgs {
  throw new UnimplementedError("extractSyncArgs");
}
