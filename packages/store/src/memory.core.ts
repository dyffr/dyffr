import {
  type BaselineEntry,
  type IntentRecord,
  type IntentStore,
  type ProtocolVersion,
  type ScopeMetadata,
  type StoreBundle,
  blake3Digest,
  encodeBase64Url,
  encodeUtf8,
  findUniquePrefixHit,
} from "@dyffr/contracts";
import type { MemoryBaselineStoreState, MemoryStoreOptions } from "./store.types";

function stripVerScopeKeys(ver: ProtocolVersion, keys: readonly string[]): readonly string[] {
  const prefix = `${String(ver)}:`;
  const out: string[] = [];
  for (const key of keys) {
    if (key.startsWith(prefix)) out.push(key.slice(prefix.length));
  }
  return out;
}

export function createMemoryStoreStateCore(maxEntriesPerScope: number): MemoryBaselineStoreState {
  return { maxEntriesPerScope, baselines: new Map(), scopeMeta: new Map() };
}

export async function memoryGetBaselineCore(
  state: MemoryBaselineStoreState,
  ver: ProtocolVersion,
  scopeOrPrefix: string,
  stateOrPrefix: string,
): Promise<BaselineEntry | null> {
  const scopeHit = findUniquePrefixHit(stripVerScopeKeys(ver, [...state.baselines.keys()]), scopeOrPrefix);
  if (scopeHit === "miss" || scopeHit === "ambiguous") return null;
  const scopeMap = state.baselines.get(`${String(ver)}:${scopeHit}`);
  if (scopeMap === undefined) return null;
  const stateHit = findUniquePrefixHit([...scopeMap.keys()], stateOrPrefix);
  if (stateHit === "miss" || stateHit === "ambiguous") return null;
  const entry = scopeMap.get(stateHit);
  if (entry === undefined) return null;
  scopeMap.delete(stateHit);
  scopeMap.set(stateHit, entry);
  return entry;
}

export async function memoryPutBaselineCore(state: MemoryBaselineStoreState, entry: BaselineEntry): Promise<void> {
  const key = `${String(entry.protocolVer)}:${entry.scope}`;
  let scopeMap = state.baselines.get(key);
  if (scopeMap === undefined) {
    scopeMap = new Map();
    state.baselines.set(key, scopeMap);
  }
  scopeMap.delete(entry.stateDigest);
  scopeMap.set(entry.stateDigest, { ...entry, createdAtMs: entry.createdAtMs ?? Date.now() });
  while (scopeMap.size > state.maxEntriesPerScope) {
    const oldest = scopeMap.keys().next().value;
    if (oldest === undefined) break;
    scopeMap.delete(oldest);
  }
}

export async function memoryGetScopeMetaCore(
  state: MemoryBaselineStoreState,
  ver: ProtocolVersion,
  scopeOrPrefix: string,
): Promise<ScopeMetadata | null> {
  const scopeHit = findUniquePrefixHit(stripVerScopeKeys(ver, [...state.scopeMeta.keys()]), scopeOrPrefix);
  if (scopeHit === "miss" || scopeHit === "ambiguous") return null;
  return state.scopeMeta.get(`${String(ver)}:${scopeHit}`) ?? null;
}

export async function memoryPutScopeMetaCore(
  state: MemoryBaselineStoreState,
  ver: ProtocolVersion,
  scope: string,
  meta: ScopeMetadata,
): Promise<void> {
  state.scopeMeta.set(`${String(ver)}:${scope}`, meta);
}

export async function memorySweepCore(state: MemoryBaselineStoreState, maxBytes: number, ttlMs: number): Promise<number> {
  const now = Date.now();
  let removed = 0;
  let totalEntries = 0;
  for (const scopeMap of state.baselines.values()) {
    for (const [digest, entry] of scopeMap) {
      if (ttlMs > 0 && now - (entry.createdAtMs ?? now) > ttlMs) {
        scopeMap.delete(digest);
        removed++;
      } else {
        totalEntries++;
      }
    }
  }
  const maxAllowed = Math.max(0, Math.floor(maxBytes / 256));
  while (totalEntries > maxAllowed) {
    let evicted = false;
    for (const scopeMap of state.baselines.values()) {
      const oldest = scopeMap.keys().next().value;
      if (oldest === undefined) continue;
      scopeMap.delete(oldest);
      totalEntries--;
      removed++;
      evicted = true;
      break;
    }
    if (!evicted) break;
  }
  return removed;
}

function createMemoryIntentStore(): IntentStore {
  const records = new Map<string, IntentRecord>();
  const keyOf = (ver: ProtocolVersion, scope: string, opId: string): string => `${String(ver)}:${scope}:${opId}`;
  return {
    getIntent: async (ver, scope, opId) => records.get(keyOf(ver, scope, opId)) ?? null,
    putIntentPending: async (record) => {
      const key = keyOf(record.protocolVer, record.scope, record.opId);
      if (records.has(key)) return false;
      records.set(key, record);
      return true;
    },
    finalizeIntent: async (ver, scope, opId, update) => {
      const key = keyOf(ver, scope, opId);
      const curr = records.get(key);
      if (curr !== undefined) records.set(key, { ...curr, ...update });
    },
  };
}

export function createMemoryStoreCore(options?: MemoryStoreOptions): StoreBundle {
  const storeState = createMemoryStoreStateCore(64);
  const crypto = options?.crypto ?? {
    hmac: (val: string, fieldPath?: string): string =>
      `hmac:${encodeBase64Url(blake3Digest(encodeUtf8(`dyffr:v1:${fieldPath ?? ""}\0${val}`), 16))}`,
  };
  return {
    baselines: {
      getBaseline: (ver, s, st) => memoryGetBaselineCore(storeState, ver, s, st),
      putBaseline: (entry) => memoryPutBaselineCore(storeState, entry),
      getScopeMeta: (ver, s) => memoryGetScopeMetaCore(storeState, ver, s),
      putScopeMeta: (ver, s, m) => memoryPutScopeMetaCore(storeState, ver, s, m),
      sweep: (maxBytes, ttlMs) => memorySweepCore(storeState, maxBytes, ttlMs),
    },
    intents: options?.withIntents === false ? null : createMemoryIntentStore(),
    crypto,
  };
}
