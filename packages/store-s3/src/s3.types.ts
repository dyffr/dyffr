import type { ProtocolVersion } from "@dyffr/contracts";

export interface S3ClientAdapter {
  getBytes(key: string): Promise<Uint8Array | null>;
  getText(key: string): Promise<string | null>;
  put(key: string, data: Uint8Array | string): Promise<void>;
  del(key: string): Promise<void>;
  listKeys(prefix: string): Promise<readonly string[]>;
}

export interface S3StoreOptions {
  readonly bucket: string;
  readonly prefix?: string | undefined;
  readonly endpoint?: string | undefined;
  readonly region?: string | undefined;
  readonly protocolVer?: ProtocolVersion | undefined;
  readonly client?: S3ClientAdapter | undefined;
}
