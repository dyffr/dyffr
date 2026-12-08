import { UnimplementedError } from "@dyffr/codec";
import type { FsStoreOptions, StoreBundle } from "./store.types";

export function resolveCacheRootCore(_binName: string, _cacheDir?: string): string {
  throw new UnimplementedError("resolveCacheRoot");
}

export function createFsStoreCore(_options: FsStoreOptions): StoreBundle {
  throw new UnimplementedError("createFsStore");
}
