import type { EntityRecord } from "@dyffr/contracts";

export interface MemoryBaselineRingOptions {
  readonly maxEntriesPerScope?: number | undefined;
}

export interface MemoryBaselineRingState<TEntity extends EntityRecord = EntityRecord> {
  readonly maxEntriesPerScope: number;
  readonly scopes: Map<string, Map<string, readonly TEntity[]>>;
}
