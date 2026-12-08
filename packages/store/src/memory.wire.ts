import type { ProtocolVersion } from "@dyffr/codec";
import type { ScopeMetadata } from "@dyffr/viewsig";
import {
  createMemoryStoreCore,
  memoryGetBaselineCore,
  memoryGetScopeMetaCore,
  memoryPutBaselineCore,
  memoryPutScopeMetaCore,
  memorySweepCore,
} from "./memory.core";
import type { BaselineEntry, BaselineStore, MemoryStoreOptions, StoreBundle } from "./store.types";

export class MemoryBaselineStore implements BaselineStore {
  public readonly maxEntriesPerScope: number;

  public constructor(maxEntriesPerScope = 64) {
    this.maxEntriesPerScope = maxEntriesPerScope;
  }

  public getBaseline(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): Promise<BaselineEntry | null> {
    return memoryGetBaselineCore(this.maxEntriesPerScope, ver, scopeOrPrefix, stateOrPrefix);
  }

  public putBaseline(entry: BaselineEntry): Promise<void> {
    return memoryPutBaselineCore(this.maxEntriesPerScope, entry);
  }

  public getScopeMeta(ver: ProtocolVersion, scopeOrPrefix: string): Promise<ScopeMetadata | null> {
    return memoryGetScopeMetaCore(this.maxEntriesPerScope, ver, scopeOrPrefix);
  }

  public putScopeMeta(ver: ProtocolVersion, scope: string, meta: ScopeMetadata): Promise<void> {
    return memoryPutScopeMetaCore(this.maxEntriesPerScope, ver, scope, meta);
  }

  public sweep(maxBytes: number, ttlMs: number): Promise<number> {
    return memorySweepCore(this.maxEntriesPerScope, maxBytes, ttlMs);
  }
}

export function createMemoryStore(options?: MemoryStoreOptions): StoreBundle {
  return createMemoryStoreCore(options);
}
