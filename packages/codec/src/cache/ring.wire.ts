import type { BaselineCache, EntityRecord, ProtocolVersion } from "@dyffr/contracts";
import { createRingStateCore, ringGetCore, ringPutCore } from "./ring.core";
import type { MemoryBaselineRingOptions, MemoryBaselineRingState } from "./ring.types";

export class MemoryBaselineRing<TEntity extends EntityRecord = EntityRecord> implements BaselineCache<TEntity> {
  public readonly maxEntriesPerScope: number;
  private ringState: MemoryBaselineRingState<TEntity>;

  public constructor(options?: MemoryBaselineRingOptions) {
    this.maxEntriesPerScope = options?.maxEntriesPerScope ?? 8;
    this.ringState = createRingStateCore<TEntity>(this.maxEntriesPerScope);
  }

  public get(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): readonly TEntity[] | null {
    return ringGetCore(this.ringState, ver, scopeOrPrefix, stateOrPrefix);
  }

  public put(ver: ProtocolVersion, scope: string, state: string, entities: readonly TEntity[]): void {
    this.ringState = ringPutCore(this.ringState, ver, scope, state, entities);
  }
}

type MemoryBaselineRingCtor<TEntity extends EntityRecord> = new (options?: MemoryBaselineRingOptions) => MemoryBaselineRing<TEntity>;

export function createMemoryBaselineRing<TEntity extends EntityRecord = EntityRecord>(
  options?: MemoryBaselineRingOptions,
): MemoryBaselineRing<TEntity> {
  const ctor: MemoryBaselineRingCtor<TEntity> = MemoryBaselineRing;
  return new ctor(options);
}
