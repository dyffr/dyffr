import type { EntityRecord, ProtocolVersion } from "../common.types";

export interface BaselineCache<TEntity extends EntityRecord = EntityRecord> {
  get(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): readonly TEntity[] | null;
  put(ver: ProtocolVersion, scope: string, state: string, entities: readonly TEntity[]): void;
}

export interface MemoryBaselineRingOptions {
  readonly maxEntriesPerScope?: number | undefined;
}

export interface MemoryBaselineRingState<TEntity extends EntityRecord = EntityRecord> {
  readonly maxEntriesPerScope: number;
  readonly scopes: Map<string, Map<string, readonly TEntity[]>>;
}
