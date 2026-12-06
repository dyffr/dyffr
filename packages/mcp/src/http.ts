import { type TransportApp, UnimplementedError } from "@dyffr/viewsig";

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

export function serveMcpHttp(_app: TransportApp, _options?: McpHttpOptions): Promise<McpHttpServerHandle> {
  throw new UnimplementedError("serveMcpHttp");
}
