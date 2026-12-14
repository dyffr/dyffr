import type { CryptoProvider, EntityRecord, ProtocolVersion } from "./common.types";
import { DyffrDomainError, type DyffrErrorOptions } from "./errors.types";
import type { ScopeMetadata } from "./frame.types";

export const DYFR_MAGIC: string = "DYFR";
export const DYFI_MAGIC: string = "DYFI";
export const BIN_FORMAT_VERSION: ProtocolVersion = 1;

export type StoreErrorCode = "CORRUPT_RECORD" | "AMBIGUOUS_PREFIX" | "LOCK_CONTENTION" | "IO_ERROR" | "UNSUPPORTED";

export class StoreError extends DyffrDomainError {
  public override readonly code: StoreErrorCode;

  public constructor(code: StoreErrorCode, message: string, options?: DyffrErrorOptions) {
    super("StoreError", code, message, options);
    this.code = code;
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

interface IntentResultFields {
  readonly resultFrameText?: string | undefined;
  readonly resultFrameJson?: string | undefined;
  readonly resultToken?: string | null | undefined;
  readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined;
  readonly errorRetryable?: boolean | undefined;
  readonly actualCas?: string | undefined;
}

export interface IntentRecord extends IntentResultFields {
  readonly protocolVer: ProtocolVersion;
  readonly scope: string;
  readonly opId: string;
  readonly status: IntentStatus;
  readonly expectedCas: string | null;
  readonly intentHash?: string | undefined;
  readonly leaseExpiresAtMs: number;
}

export interface IntentFinalizeUpdate extends IntentResultFields {
  readonly status: "COMMITTED" | "ABORTED" | "EXPIRED_AMBIGUOUS";
}

export interface BaselineStore {
  getBaseline(ver: ProtocolVersion, scopeOrPrefix: string, stateOrPrefix: string): Promise<BaselineEntry | null>;
  putBaseline(entry: BaselineEntry): Promise<void>;
  getScopeMeta(ver: ProtocolVersion, scopeOrPrefix: string): Promise<ScopeMetadata | null>;
  putScopeMeta(ver: ProtocolVersion, scope: string, meta: ScopeMetadata): Promise<void>;
  sweep?: ((maxBytes: number, ttlMs: number) => Promise<number>) | undefined;
}

export interface BinBaselineDeps {
  readonly encodeBin: (entry: BaselineEntry) => Uint8Array;
  readonly decodeVerified: (
    bytes: Uint8Array,
    scope: string,
    state: string,
    onCorrupt: () => Promise<void> | void,
  ) => Promise<BaselineEntry | null>;
  readonly parseScopeMeta: (text: string) => ScopeMetadata | null;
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
