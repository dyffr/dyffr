import type { BaselineEntry, BaselineStore, IntentStore, ProtocolVersion, ScopeMetadata, StoreBundle } from "@dyffr/contracts";
import {
  createMemoryIntentStoreCore,
  createMemoryStoreCore,
  createMemoryStoreStateCore,
  memoryGetBaselineCore,
  memoryGetScopeMetaCore,
  memoryPutBaselineCore,
  memoryPutScopeMetaCore,
  memorySweepCore,
} from "./memory.core";
import type { MemoryBaselineStoreState, MemoryStoreOptions } from "./store.types";

export class MemoryBaselineStore implements BaselineStore {
  public readonly maxEntriesPerScope: number;
  private readonly storeState: MemoryBaselineStoreState;

  public constructor(maxEntriesPerScope = 64) {
    this.maxEntriesPerScope = maxEntriesPerScope;
    this.storeState = createMemoryStoreStateCore(this.maxEntriesPerScope);
  }

  public getBaseline(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): Promise<BaselineEntry | null> {
    return memoryGetBaselineCore(this.storeState, ver, scopeOrPrefix, stateOrPrefix);
  }

  public putBaseline(entry: BaselineEntry): Promise<void> {
    return memoryPutBaselineCore(this.storeState, entry);
  }

  public getScopeMeta(ver: ProtocolVersion, scopeOrPrefix: string): Promise<ScopeMetadata | null> {
    return memoryGetScopeMetaCore(this.storeState, ver, scopeOrPrefix);
  }

  public putScopeMeta(ver: ProtocolVersion, scope: string, meta: ScopeMetadata): Promise<void> {
    return memoryPutScopeMetaCore(this.storeState, ver, scope, meta);
  }

  public sweep(maxBytes: number, ttlMs: number): Promise<number> {
    return memorySweepCore(this.storeState, maxBytes, ttlMs);
  }
}

export function createMemoryStore(options?: MemoryStoreOptions): StoreBundle {
  return createMemoryStoreCore(options);
}

export function createMemoryIntentStore(): IntentStore {
  return createMemoryIntentStoreCore();
}
