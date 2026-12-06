import { type CryptoProvider, UnimplementedError } from "@dyffr/codec";
import type { StoreBundle } from "./index";

export interface FsStoreOptions {
  readonly binName: string;
  readonly cacheDir?: string | undefined;
  readonly stateDir?: string | undefined;
  readonly maxBytes?: number | undefined;
  readonly ttlMs?: number | undefined;
  readonly crypto?: CryptoProvider | undefined;
}

export function resolveCacheRoot(_binName: string, _cacheDir?: string): string {
  throw new UnimplementedError("resolveCacheRoot");
}

export function createFsStore(_options: FsStoreOptions): StoreBundle {
  throw new UnimplementedError("createFsStore");
}
