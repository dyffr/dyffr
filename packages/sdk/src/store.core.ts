import { type IntentStore, type StoreBundle, StoreError } from "@dyffr/contracts";
import { type FsStoreOptions, type MemoryStoreOptions, createFsStore, createMemoryStore } from "@dyffr/store";
import type { StoreAutoOptions, StoreFactory } from "./sdk.types";

export function createStoreFactoryCore(): StoreFactory {
  return {
    auto: (binName: string, options?: StoreAutoOptions): StoreBundle => {
      let cached: StoreBundle | null = null;
      const getStore = (): StoreBundle => {
        if (!cached) {
          cached = createFsStore({
            binName,
            cacheDir: options?.cacheDir,
            stateDir: options?.stateDir,
            maxBytes: options?.maxBytes,
            ttlMs: options?.ttlMs,
          });
        }
        return cached;
      };
      const getIntents = (): IntentStore => {
        const intents = getStore().intents;
        if (!intents) throw new StoreError("UNSUPPORTED", `Store.auto(${binName}): backend does not expose an intent store`);
        return intents;
      };
      return {
        baselines: {
          getBaseline: (ver, scopeOrPrefix, stateOrPrefix) => getStore().baselines.getBaseline(ver, scopeOrPrefix, stateOrPrefix),
          putBaseline: (entry) => getStore().baselines.putBaseline(entry),
          getScopeMeta: (ver, scopeOrPrefix) => getStore().baselines.getScopeMeta(ver, scopeOrPrefix),
          putScopeMeta: (ver, scope, meta) => getStore().baselines.putScopeMeta(ver, scope, meta),
          sweep: (maxBytes, ttlMs) => getStore().baselines.sweep?.(maxBytes, ttlMs) ?? Promise.resolve(0),
        },
        intents: {
          getIntent: (ver, scope, opId) => getIntents().getIntent(ver, scope, opId),
          putIntentPending: (record) => getIntents().putIntentPending(record),
          finalizeIntent: (ver, scope, opId, update) => getIntents().finalizeIntent(ver, scope, opId, update),
        },
        crypto: {
          hmac: (value: string, fieldPath?: string): string => getStore().crypto.hmac(value, fieldPath),
          versionId: (value: string): string => getStore().crypto.versionId?.(value) ?? getStore().crypto.hmac(value),
        },
      };
    },
    fs: (options: FsStoreOptions): StoreBundle => createFsStore(options),
    memory: (options?: MemoryStoreOptions): StoreBundle => createMemoryStore(options),
  };
}
