import { type BaselineStore, type ProtocolVersion, UnimplementedError } from "@dyffr/contracts";
import type { S3StoreOptions } from "./s3.types";

export function buildS3ObjectKeyCore(_prefix: string, _ver: ProtocolVersion, _scope: string, _file: string): string {
  throw new UnimplementedError("buildS3ObjectKey");
}

export function createS3StoreCore(_options: S3StoreOptions): BaselineStore {
  throw new UnimplementedError("createS3Store");
}
