import { type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
import type { BaselineStore } from "@dyffr/store";

export interface S3StoreOptions {
  readonly bucket: string;
  readonly prefix?: string | undefined;
  readonly endpoint?: string | undefined;
  readonly region?: string | undefined;
  readonly protocolVer?: ProtocolVersion | undefined;
}

export function buildS3ObjectKey(_prefix: string, _ver: ProtocolVersion, _scope: string, _file: string): string {
  throw new UnimplementedError("buildS3ObjectKey");
}

export function createS3Store(_options: S3StoreOptions): BaselineStore {
  throw new UnimplementedError("createS3Store");
}
