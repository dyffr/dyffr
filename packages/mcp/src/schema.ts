import {
  type AxisFlags,
  type JsonObject,
  type JsonSchemaObject,
  type TransportApp,
  type TransportCapabilities,
  UnimplementedError,
} from "@dyffr/viewsig";

export interface McpSyncInput extends Pick<AxisFlags, "after" | "budget" | "fields" | "have" | "repair" | "since"> {
  readonly if_state?: string | undefined;
  readonly op_id?: string | undefined;
  readonly plan?: boolean | undefined;
  readonly allow_racy_cas?: boolean | undefined;
  readonly until?: string | undefined;
  readonly timeout?: string | undefined;
}

export interface McpToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchemaObject;
}

export interface ExtractedMcpArgs {
  readonly args: JsonObject;
  readonly sync: AxisFlags;
}

export function buildMcpTools(_app: TransportApp, _capabilities: TransportCapabilities): readonly McpToolDefinition[] {
  throw new UnimplementedError("buildMcpTools");
}

export function extractSyncArgs(_rawArgs: JsonObject, _capabilities: TransportCapabilities): ExtractedMcpArgs {
  throw new UnimplementedError("extractSyncArgs");
}
