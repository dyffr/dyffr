import { type AxisFlags, type JsonObject, type ProtocolVersion, UnimplementedError, type ViewSig } from "@dyffr/viewsig";
import type { McpToolCallResult } from "./mapper";

export interface McpClientProxyOptions {
  readonly keyField?: string | undefined;
  readonly protocolVer?: ProtocolVersion | undefined;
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

export function createMcpClientProxy(_options: McpClientProxyOptions): McpClientProxy {
  throw new UnimplementedError("createMcpClientProxy");
}
