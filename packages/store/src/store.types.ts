import { type CryptoProvider, DyffrDomainError, type EntityRecord, type ProtocolVersion } from "@dyffr/codec";
import type { ScopeMetadata } from "@dyffr/viewsig";

export const DYFR_MAGIC: string = "DYFR";
export const DYFI_MAGIC: string = "DYFI";
export const BIN_FORMAT_VERSION: ProtocolVersion = 1;

export type StoreErrorCode = "CORRUPT_RECORD" | "AMBIGUOUS_PREFIX" | "LOCK_CONTENTION" | "IO_ERROR" | "UNSUPPORTED";

export class StoreError extends DyffrDomainError<StoreErrorCode> {
  public constructor(code: StoreErrorCode, message: string, retryable = false) {
    super("StoreError", code, message, retryable);
  }
}

export interface BaselineEntry {
  readonly protocolVer: ProtocolVersion;
  readonly scope: string;
  readonly stateDigest: string;
  readonly cas: string;
  readonly entities: readonly EntityRecord[];
  readonly createdAtMs?: number | undefined;
}

export type IntentStatus = "PENDING" | "COMMITTED" | "ABORTED" | "EXPIRED_AMBIGUOUS";

export interface IntentRecord {
  readonly protocolVer: ProtocolVersion;
  readonly scope: string;
  readonly opId: string;
  readonly status: IntentStatus;
  readonly expectedCas: string | null;
  readonly leaseExpiresAtMs: number;
  readonly resultFrameText?: string | undefined;
  readonly resultFrameJson?: string | undefined;
  readonly resultToken?: string | null | undefined;
  readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined;
  readonly errorRetryable?: boolean | undefined;
  readonly actualCas?: string | undefined;
}

export interface IntentFinalizeUpdate {
  readonly status: "COMMITTED" | "ABORTED" | "EXPIRED_AMBIGUOUS";
  readonly resultFrameText?: string | undefined;
  readonly resultFrameJson?: string | undefined;
  readonly resultToken?: string | null | undefined;
  readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined;
  readonly errorRetryable?: boolean | undefined;
  readonly actualCas?: string | undefined;
}

export interface BaselineStore {
  getBaseline(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): Promise<BaselineEntry | null>;
  putBaseline(entry: BaselineEntry): Promise<void>;
  getScopeMeta(ver: ProtocolVersion, scopeOrPrefix: string): Promise<ScopeMetadata | null>;
  putScopeMeta(ver: ProtocolVersion, scope: string, meta: ScopeMetadata): Promise<void>;
  sweep?: ((maxBytes: number, ttlMs: number) => Promise<number>) | undefined;
}

export interface IntentStore {
  getIntent(ver: ProtocolVersion, scope: string, opId: string): Promise<IntentRecord | null>;
  putIntentPending(record: IntentRecord): Promise<boolean>;
  finalizeIntent(ver: ProtocolVersion, scope: string, opId: string, update: IntentFinalizeUpdate): Promise<void>;
}

export interface StoreBundle {
  readonly baselines: BaselineStore;
  readonly intents: IntentStore | null;
  readonly crypto: CryptoProvider;
}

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
