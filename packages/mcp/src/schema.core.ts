import { type JsonObject, type TransportApp, type TransportCapabilities, UnimplementedError } from "@dyffr/contracts";
import type { ExtractedMcpArgs, McpToolDefinition } from "./mcp.types";

export function buildMcpToolsCore(_app: TransportApp): readonly McpToolDefinition[] {
  throw new UnimplementedError("buildMcpTools");
}

export function extractSyncArgsCore(_rawArgs: JsonObject, _capabilities: TransportCapabilities): ExtractedMcpArgs {
  throw new UnimplementedError("extractSyncArgs");
}
