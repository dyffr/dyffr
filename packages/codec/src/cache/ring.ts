import { UnimplementedError } from "../errors";
import type { EntityRecord, ProtocolVersion } from "../schema/crypto";

export interface BaselineCache<TEntity extends EntityRecord = EntityRecord> {
  get(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): readonly TEntity[] | null;
  put(ver: ProtocolVersion, scope: string, state: string, entities: readonly TEntity[]): void;
}

export interface MemoryBaselineRingOptions {
  readonly maxEntriesPerScope?: number | undefined;
}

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
