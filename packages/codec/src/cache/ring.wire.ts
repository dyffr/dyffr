import type { EntityRecord, ProtocolVersion } from "../schema/crypto.types";
import { ringGetCore, ringPutCore } from "./ring.core";
import type { BaselineCache, MemoryBaselineRingOptions } from "./ring.types";

export class MemoryBaselineRing<TEntity extends EntityRecord = EntityRecord> implements BaselineCache<TEntity> {
  public readonly maxEntriesPerScope: number;

  public constructor(options?: MemoryBaselineRingOptions) {
    this.maxEntriesPerScope = options?.maxEntriesPerScope ?? 8;
  }

  public get(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): readonly TEntity[] | null {
    return ringGetCore<TEntity>(this.maxEntriesPerScope, ver, scopeOrPrefix, stateOrPrefix);
  }

  public put(ver: ProtocolVersion, scope: string, state: string, entities: readonly TEntity[]): void {
    ringPutCore(this.maxEntriesPerScope, ver, scope, state, entities);
  }
}
