import { type EntityRecord, type ProtocolVersion, findUniquePrefixHit } from "@dyffr/contracts";
import type { MemoryBaselineRingState } from "./ring.types";

function stripVerPrefix(ver: ProtocolVersion, compositeKeys: readonly string[]): readonly string[] {
  const prefix = `${String(ver)}:`;
  const out: string[] = [];
  for (const key of compositeKeys) {
    if (key.startsWith(prefix)) out.push(key.slice(prefix.length));
  }
  return out;
}

export function createRingStateCore<TEntity extends EntityRecord>(maxEntriesPerScope: number): MemoryBaselineRingState<TEntity> {
  return {
    maxEntriesPerScope,
    scopes: new Map(),
  };
}

export function ringGetCore<TEntity extends EntityRecord>(
  state: MemoryBaselineRingState<TEntity>,
  ver: ProtocolVersion,
  scopeOrPrefix: string,
  stateOrPrefix: string,
): readonly TEntity[] | null {
  const scopeHit = findUniquePrefixHit(stripVerPrefix(ver, [...state.scopes.keys()]), scopeOrPrefix);
  if (scopeHit === "miss" || scopeHit === "ambiguous") return null;
  const scopeMap = state.scopes.get(`${String(ver)}:${scopeHit}`);
  if (scopeMap === undefined) return null;
  const stateHit = findUniquePrefixHit([...scopeMap.keys()], stateOrPrefix);
  if (stateHit === "miss" || stateHit === "ambiguous") return null;
  return scopeMap.get(stateHit) ?? null;
}

export function ringPutCore<TEntity extends EntityRecord>(
  state: MemoryBaselineRingState<TEntity>,
  ver: ProtocolVersion,
  scope: string,
  stateDigest: string,
  entities: readonly TEntity[],
): MemoryBaselineRingState<TEntity> {
  const compositeScope = `${String(ver)}:${scope}`;
  const nextScopes = new Map(state.scopes);
  const nextScopeMap = new Map(nextScopes.get(compositeScope) ?? []);
  nextScopeMap.delete(stateDigest);
  nextScopeMap.set(stateDigest, entities);
  while (nextScopeMap.size > state.maxEntriesPerScope) {
    const oldest = nextScopeMap.keys().next().value;
    if (oldest === undefined) break;
    nextScopeMap.delete(oldest);
  }
  nextScopes.set(compositeScope, nextScopeMap);
  return { maxEntriesPerScope: state.maxEntriesPerScope, scopes: nextScopes };
}
