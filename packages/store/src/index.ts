import { type CryptoProvider, DyffrDomainError, type EntityRecord, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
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
  readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined;
  readonly errorRetryable?: boolean | undefined;
  readonly actualCas?: string | undefined;
}

export interface IntentFinalizeUpdate {
  readonly status: "COMMITTED" | "ABORTED" | "EXPIRED_AMBIGUOUS";
  readonly resultFrameText?: string | undefined;
  readonly resultFrameJson?: string | undefined;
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

export function encodeBinRecord(_entry: BaselineEntry): Uint8Array {
  throw new UnimplementedError("encodeBinRecord");
}

export function decodeBinRecord(_bytes: Uint8Array, _scope: string, _expectedStateOrPrefix?: string): BaselineEntry {
  throw new UnimplementedError("decodeBinRecord");
}

export function encodeIntentRecord(_record: IntentRecord): Uint8Array {
  throw new UnimplementedError("encodeIntentRecord");
}

export function decodeIntentRecord(_bytes: Uint8Array): IntentRecord {
  throw new UnimplementedError("decodeIntentRecord");
}

export { createFsStore, type FsStoreOptions, resolveCacheRoot } from "./fs";
export { acquireFlock, type FileLockHandle, releaseFlock, tryAcquireFlock } from "./lock";
export { createMemoryStore, MemoryBaselineStore, type MemoryStoreOptions } from "./memory";
export { createDefaultCryptoProvider, formatSecretHmac, resolveSecretKeyPath } from "./secrets";
