import { UnimplementedError } from "@dyffr/codec";
import type { FsStoreOptions, StoreBundle } from "./store.types";

export function resolveCacheRoot(_binName: string, _cacheDir?: string): string {
  throw new UnimplementedError("resolveCacheRoot");
}

export function createFsStore(_options: FsStoreOptions): StoreBundle {
  throw new UnimplementedError("createFsStore");
}
