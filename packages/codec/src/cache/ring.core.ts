import type { EntityRecord, ProtocolVersion } from "../common.types";
import { UnimplementedError } from "../errors.types";
import type { MemoryBaselineRingState } from "./ring.types";

export function createRingStateCore<TEntity extends EntityRecord>(maxEntriesPerScope: number): MemoryBaselineRingState<TEntity> {
  return {
    maxEntriesPerScope,
    scopes: new Map(),
  };
}

export function ringGetCore<TEntity extends EntityRecord>(
  _state: MemoryBaselineRingState<TEntity>,
  _ver: ProtocolVersion,
  _scopeOrPrefix: string,
  _stateOrPrefix: string,
): readonly TEntity[] | null {
  throw new UnimplementedError("MemoryBaselineRing.get");
}

export function ringPutCore<TEntity extends EntityRecord>(
  _state: MemoryBaselineRingState<TEntity>,
  _ver: ProtocolVersion,
  _scope: string,
  _stateDigest: string,
  _entities: readonly TEntity[],
): void {
  throw new UnimplementedError("MemoryBaselineRing.put");
}
