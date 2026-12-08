import type { EntityRecord, ProtocolVersion } from "../schema/crypto.types";

export interface BaselineCache<TEntity extends EntityRecord = EntityRecord> {
  get(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): readonly TEntity[] | null;
  put(ver: ProtocolVersion, scope: string, state: string, entities: readonly TEntity[]): void;
}

export interface MemoryBaselineRingOptions {
  readonly maxEntriesPerScope?: number | undefined;
}
