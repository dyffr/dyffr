import { type TransportApp, UnimplementedError } from "@dyffr/viewsig";

export interface McpStdioOptions {
  readonly protocolVersion?: string | undefined;
  readonly authHeader?: string | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
}

export function serveMcpStdio(_app: TransportApp, _options?: McpStdioOptions): Promise<void> {
  throw new UnimplementedError("serveMcpStdio");
}
