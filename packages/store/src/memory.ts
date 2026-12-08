import { type CryptoProvider, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
import type { ScopeMetadata } from "@dyffr/viewsig";
import type { BaselineEntry, BaselineStore, StoreBundle } from "./index";

export interface MemoryStoreOptions {
  readonly binName?: string | undefined;
  readonly crypto?: CryptoProvider | undefined;
  readonly withIntents?: boolean | undefined;
}

export class MemoryBaselineStore implements BaselineStore {
  public readonly maxEntriesPerScope: number;

  public constructor(maxEntriesPerScope = 64) {
    this.maxEntriesPerScope = maxEntriesPerScope;
  }

  public getBaseline(_ver: ProtocolVersion, _scopeOrPrefix: string, _stateOrPrefix: string): Promise<BaselineEntry | null> {
    throw new UnimplementedError("MemoryBaselineStore.getBaseline");
  }

  public putBaseline(_entry: BaselineEntry): Promise<void> {
    throw new UnimplementedError("MemoryBaselineStore.putBaseline");
  }

  public getScopeMeta(_ver: ProtocolVersion, _scopeOrPrefix: string): Promise<ScopeMetadata | null> {
    throw new UnimplementedError("MemoryBaselineStore.getScopeMeta");
  }

  public putScopeMeta(_ver: ProtocolVersion, _scope: string, _meta: ScopeMetadata): Promise<void> {
    throw new UnimplementedError("MemoryBaselineStore.putScopeMeta");
  }

  public sweep(_maxBytes: number, _ttlMs: number): Promise<number> {
    throw new UnimplementedError("MemoryBaselineStore.sweep");
  }
}

export function createMemoryStore(_options?: MemoryStoreOptions): StoreBundle {
  throw new UnimplementedError("createMemoryStore");
}
