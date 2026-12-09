import type { ProtocolVersion } from "@dyffr/contracts";

export interface S3StoreOptions {
  readonly bucket: string;
  readonly prefix?: string | undefined;
  readonly endpoint?: string | undefined;
  readonly region?: string | undefined;
  readonly protocolVer?: ProtocolVersion | undefined;
}
