import { type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
import type { ScopeMetadata } from "@dyffr/viewsig";
import type { BaselineEntry, MemoryBaselineStoreState, MemoryStoreOptions, StoreBundle } from "./store.types";

export function createMemoryStoreStateCore(maxEntriesPerScope: number): MemoryBaselineStoreState {
  return {
    maxEntriesPerScope,
    baselines: new Map(),
    scopeMeta: new Map(),
  };
}

export function memoryGetBaselineCore(
  _state: MemoryBaselineStoreState,
  _ver: ProtocolVersion,
  _scopeOrPrefix: string,
  _stateOrPrefix: string,
): Promise<BaselineEntry | null> {
  throw new UnimplementedError("MemoryBaselineStore.getBaseline");
}

export function memoryPutBaselineCore(_state: MemoryBaselineStoreState, _entry: BaselineEntry): Promise<void> {
  throw new UnimplementedError("MemoryBaselineStore.putBaseline");
}

export function memoryGetScopeMetaCore(
  _state: MemoryBaselineStoreState,
  _ver: ProtocolVersion,
  _scopeOrPrefix: string,
): Promise<ScopeMetadata | null> {
  throw new UnimplementedError("MemoryBaselineStore.getScopeMeta");
}

export function memoryPutScopeMetaCore(
  _state: MemoryBaselineStoreState,
  _ver: ProtocolVersion,
  _scope: string,
  _meta: ScopeMetadata,
): Promise<void> {
  throw new UnimplementedError("MemoryBaselineStore.putScopeMeta");
}

export function memorySweepCore(_state: MemoryBaselineStoreState, _maxBytes: number, _ttlMs: number): Promise<number> {
  throw new UnimplementedError("MemoryBaselineStore.sweep");
}

export function createMemoryStoreCore(_options?: MemoryStoreOptions): StoreBundle {
  throw new UnimplementedError("createMemoryStore");
}
