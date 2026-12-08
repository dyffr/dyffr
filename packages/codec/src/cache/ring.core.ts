import { UnimplementedError } from "../errors.types";
import type { EntityRecord, ProtocolVersion } from "../schema/crypto.types";
import type { BaselineCache, MemoryBaselineRingOptions } from "./ring.types";

export class MemoryBaselineRing<TEntity extends EntityRecord = EntityRecord> implements BaselineCache<TEntity> {
  public readonly maxEntriesPerScope: number;

  public constructor(options?: MemoryBaselineRingOptions) {
    this.maxEntriesPerScope = options?.maxEntriesPerScope ?? 8;
  }

  public get(_ver: ProtocolVersion, _scopeOrPrefix: string, _stateOrPrefix: string): readonly TEntity[] | null {
    throw new UnimplementedError("MemoryBaselineRing.get");
  }

  public put(_ver: ProtocolVersion, _scope: string, _state: string, _entities: readonly TEntity[]): void {
    throw new UnimplementedError("MemoryBaselineRing.put");
  }
}
