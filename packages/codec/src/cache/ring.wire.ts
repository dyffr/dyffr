import type { BaselineCache, EntityRecord, ProtocolVersion } from "@dyffr/contracts";
import { createRingStateCore, ringGetCore, ringPutCore } from "./ring.core";
import type { MemoryBaselineRingOptions, MemoryBaselineRingState } from "./ring.types";

export interface MemoryBaselineRing<TEntity extends EntityRecord = EntityRecord> extends BaselineCache<TEntity> {
  readonly maxEntriesPerScope: number;
}

export function createMemoryBaselineRing<TEntity extends EntityRecord = EntityRecord>(
  options?: MemoryBaselineRingOptions,
): MemoryBaselineRing<TEntity> {
  const maxEntriesPerScope = options?.maxEntriesPerScope ?? 8;
  const ringState: MemoryBaselineRingState<TEntity> = createRingStateCore<TEntity>(maxEntriesPerScope);
  return {
    maxEntriesPerScope,
    get: (ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): readonly TEntity[] | null =>
      ringGetCore<TEntity>(ringState, ver, scopeOrPrefix, stateOrPrefix),
    put: (ver: ProtocolVersion, scope: string, state: string, entities: readonly TEntity[]): void => {
      ringPutCore(ringState, ver, scope, state, entities);
    },
  };
}
