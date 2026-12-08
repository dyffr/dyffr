import {
  type FsStoreOptions,
  type IntentStore,
  type MemoryStoreOptions,
  type StoreBundle,
  StoreError,
  createFsStore,
  createMemoryStore,
} from "@dyffr/store";

export interface StoreAutoOptions {
  readonly cacheDir?: string | undefined;
  readonly stateDir?: string | undefined;
  readonly maxBytes?: number | undefined;
  readonly ttlMs?: number | undefined;
}

export interface StoreFactory {
  auto(binName: string, options?: StoreAutoOptions): StoreBundle;
  fs(options: FsStoreOptions): StoreBundle;
  memory(options?: MemoryStoreOptions): StoreBundle;
}

export const Store: StoreFactory = {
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
