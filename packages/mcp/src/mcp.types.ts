import type {
  AxisFlags,
  JsonObject,
  JsonSchemaObject,
  ProtocolVersion,
  TransportApp,
  TransportCapabilities,
  TransportInvocationResult,
  TransportOutcome,
  TransportProgressEvent,
  ViewSig,
} from "@dyffr/contracts";

export interface McpTransportDeps {
  readonly buildTools: (app: TransportApp) => readonly McpToolDefinition[];
  readonly extractSync: (rawArgs: JsonObject, caps: TransportCapabilities, commandKind?: "query" | "mutate" | null) => ExtractedMcpArgs;
  readonly mapOutcome: (result: TransportInvocationResult) => McpToolCallResult;
  readonly formatProgress: (token: string | number, event: TransportProgressEvent) => McpProgressNotification;
  readonly formatLog: (level: "debug" | "info" | "warning" | "error", data: string, logger?: string) => McpLogNotification;
}

export interface ServeMcpOptions {
  readonly transport?: "stdio" | "http" | undefined;
  readonly port?: number | undefined;
  readonly hostname?: string | undefined;
  readonly path?: string | undefined;
  readonly authHeader?: string | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
}

export interface McpTextContent {
  readonly type: "text";
  readonly text: string;
}

export interface McpToolCallMeta {
  readonly outcome?: TransportOutcome | undefined;
  readonly retryable?: boolean | undefined;
  readonly trace_id?: string | undefined;
}

export interface McpToolCallResult {
  readonly isError: boolean;
  readonly content: readonly McpTextContent[];
  readonly _meta?: McpToolCallMeta | undefined;
}

export interface McpProgressNotification {
  readonly method: "notifications/progress";
  readonly params: {
    readonly progressToken: string | number;
    readonly progress: number;
    readonly total?: number | undefined;
    readonly message: string;
  };
}

export interface McpLogNotification {
  readonly method: "notifications/message";
  readonly params: {
    readonly level: "debug" | "info" | "warning" | "error";
    readonly logger?: string | undefined;
    readonly data: string;
  };
}

export interface McpResourceUpdatedNotification {
  readonly method: "notifications/resources/updated";
  readonly params: {
    readonly uri: string;
  };
}

export interface McpClientProxyOptions {
  readonly keyField?: string | undefined;
  readonly protocolVer?: ProtocolVersion | undefined;
  readonly mutateTools?: readonly string[] | undefined;
  readonly applyFrame?:
    | ((prev: ReadonlyMap<string, JsonObject>, frameText: string, keyField: string) => ReadonlyMap<string, JsonObject>)
    | undefined;
  readonly computeAttestation?: ((entities: readonly JsonObject[], keyField: string, viewSig: ViewSig | null) => string) | undefined;
  readonly callTool: (name: string, args: JsonObject) => Promise<McpToolCallResult>;
}

export interface McpClientProxy {
  call(name: string, args: JsonObject, sync?: AxisFlags): Promise<McpToolCallResult>;
  resetCache(): void;
}

export interface McpHttpOptions {
  readonly port?: number | undefined;
  readonly hostname?: string | undefined;
  readonly path?: string | undefined;
}

export interface McpHttpServerHandle {
  readonly url: string;
  readonly port: number;
  stop(): Promise<void>;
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

export interface McpStdioOptions {
  readonly protocolVersion?: string | undefined;
  readonly authHeader?: string | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
}

export type McpTransportArgs =
  | { readonly mode: "stdio" }
  | { readonly mode: "http"; readonly port: number }
  | { readonly mode: "invalid"; readonly hint: string };
