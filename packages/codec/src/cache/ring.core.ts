import type { EntityRecord, ProtocolVersion } from "@dyffr/contracts";
import { resolveDigestPrefix } from "@dyffr/viewsig";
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
  const scopeMatch = resolveDigestPrefix(stripVerPrefix(ver, [...state.scopes.keys()]), scopeOrPrefix);
  if (scopeMatch.status !== "hit") return null;
  const scopeMap = state.scopes.get(`${String(ver)}:${scopeMatch.value}`);
  if (scopeMap === undefined) return null;
  const stateMatch = resolveDigestPrefix([...scopeMap.keys()], stateOrPrefix);
  if (stateMatch.status !== "hit") return null;
  return scopeMap.get(stateMatch.value) ?? null;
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
