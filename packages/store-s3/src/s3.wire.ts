import type { ProtocolVersion } from "@dyffr/codec";
import type { BaselineStore } from "@dyffr/store";
import { buildS3ObjectKeyCore, createS3StoreCore } from "./s3.core";
import type { S3StoreOptions } from "./s3.types";

export function buildS3ObjectKey(prefix: string, ver: ProtocolVersion, scope: string, file: string): string {
  return buildS3ObjectKeyCore(prefix, ver, scope, file);
}

export function createS3Store(options: S3StoreOptions): BaselineStore {
  return createS3StoreCore(options);
}
