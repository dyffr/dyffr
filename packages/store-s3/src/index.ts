import { type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
import type { BaselineEntry, BaselineStore } from "@dyffr/store";
import type { ScopeMetadata } from "@dyffr/viewsig";

export interface S3StoreOptions {
  readonly bucket: string;
  readonly prefix?: string | undefined;
  readonly endpoint?: string | undefined;
  readonly region?: string | undefined;
  readonly protocolVer?: ProtocolVersion | undefined;
  readonly seedEntry?: BaselineEntry | undefined;
  readonly defaultScopeMeta?: ScopeMetadata | undefined;
}

export function createS3Store(_options: S3StoreOptions): BaselineStore {
  throw new UnimplementedError("createS3Store");
}
