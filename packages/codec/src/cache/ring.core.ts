import { UnimplementedError } from "../errors.types";
import type { EntityRecord, ProtocolVersion } from "../schema/crypto.types";

export function ringGetCore<TEntity extends EntityRecord>(
  _maxEntriesPerScope: number,
  _ver: ProtocolVersion,
  _scopeOrPrefix: string,
  _stateOrPrefix: string,
): readonly TEntity[] | null {
  throw new UnimplementedError("MemoryBaselineRing.get");
}

export function ringPutCore<TEntity extends EntityRecord>(
  _maxEntriesPerScope: number,
  _ver: ProtocolVersion,
  _scope: string,
  _state: string,
  _entities: readonly TEntity[],
): void {
  throw new UnimplementedError("MemoryBaselineRing.put");
}
