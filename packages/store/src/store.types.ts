import type { BaselineEntry, CryptoProvider, ScopeMetadata } from "@dyffr/contracts";

export interface FsStoreOptions {
  readonly binName: string;
  readonly cacheDir?: string | undefined;
  readonly stateDir?: string | undefined;
  readonly maxBytes?: number | undefined;
  readonly ttlMs?: number | undefined;
  readonly crypto?: CryptoProvider | undefined;
}

export interface FileLockHandle {
  readonly path: string;
  readonly fd: number;
}

export interface MemoryStoreOptions {
  readonly binName?: string | undefined;
  readonly crypto?: CryptoProvider | undefined;
  readonly withIntents?: boolean | undefined;
}

export interface MemoryBaselineStoreState {
  readonly maxEntriesPerScope: number;
  readonly baselines: Map<string, Map<string, BaselineEntry>>;
  readonly scopeMeta: Map<string, ScopeMetadata>;
}
