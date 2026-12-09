import type { BaselineCache, EntityRecord, ProtocolVersion } from "@dyffr/contracts";
import { createRingStateCore, ringGetCore, ringPutCore } from "./ring.core";
import type { MemoryBaselineRingOptions, MemoryBaselineRingState } from "./ring.types";

export interface MemoryBaselineRing<TEntity extends EntityRecord = EntityRecord> extends BaselineCache<TEntity> {
  readonly maxEntriesPerScope: number;
}

class MemoryBaselineRingImpl<TEntity extends EntityRecord> implements MemoryBaselineRing<TEntity> {
  public readonly maxEntriesPerScope: number;
  private ringState: MemoryBaselineRingState<TEntity>;

  public constructor(maxEntriesPerScope: number) {
    this.maxEntriesPerScope = maxEntriesPerScope;
    this.ringState = createRingStateCore<TEntity>(maxEntriesPerScope);
  }

  public get(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): readonly TEntity[] | null {
    return ringGetCore(this.ringState, ver, scopeOrPrefix, stateOrPrefix);
  }

  public put(ver: ProtocolVersion, scope: string, state: string, entities: readonly TEntity[]): void {
    this.ringState = ringPutCore(this.ringState, ver, scope, state, entities);
  }
}

type RingCtor = new <TEntity extends EntityRecord = EntityRecord>(maxEntriesPerScope: number) => MemoryBaselineRing<TEntity>;

const RingCtor: RingCtor = MemoryBaselineRingImpl;

export function createMemoryBaselineRing<TEntity extends EntityRecord = EntityRecord>(
  options?: MemoryBaselineRingOptions,
): MemoryBaselineRing<TEntity> {
  return new RingCtor(options?.maxEntriesPerScope ?? 8);
}
