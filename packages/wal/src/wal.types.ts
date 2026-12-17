import {
  DyffrDomainError,
  type EntityRecord,
  type FramePayload,
  type IntentRecord,
  type IntentStore,
  type MutateOutcome,
  type ProtocolVersion,
  type ViewSigErrorCode,
} from "@dyffr/contracts";

export type WalErrorCode = "MISSING_OP_ID" | "EXPIRED_AMBIGUOUS" | "AMBIGUOUS_COMMIT" | ViewSigErrorCode;

export class WalError extends DyffrDomainError {
  public override readonly code: WalErrorCode;

  public constructor(code: WalErrorCode, opId: string, message: string, retryable = false) {
    super("WalError", code, message, { retryable, details: { opId } });
    this.code = code;
  }
}

export interface WalConfig {
  readonly leaseTtlMs?: number | undefined;
  readonly protocolVer?: ProtocolVersion | undefined;
}

export interface WalRunParams {
  readonly store: IntentStore;
  readonly scope: string;
  readonly opId: string;
  readonly expectedCas: string | null;
  readonly intentHash?: string | undefined;
  readonly execute: () => Promise<MutateOutcome>;
  readonly reconcile: (opId: string) => Promise<MutateOutcome | null>;
  readonly renderCommitted: (outcome: Extract<MutateOutcome, { readonly kind: "committed" }>) => Promise<FramePayload>;
  readonly renderConflict?: ((outcome: Extract<MutateOutcome, { readonly kind: "cas_conflict" }>) => Promise<FramePayload>) | undefined;
}

export type WalRunResult =
  | {
      readonly status: "committed";
      readonly frame: FramePayload;
      readonly replayed: boolean;
    }
  | {
      readonly status: "cas_conflict";
      readonly actualCas?: string | undefined;
      readonly entities?: readonly EntityRecord[] | undefined;
      readonly frame?: FramePayload | undefined;
    }
  | { readonly status: "rejected"; readonly code: string; readonly message: string; readonly retryable: boolean }
  | { readonly status: "ambiguous"; readonly opId: string; readonly message: string; readonly lastRecord?: IntentRecord | undefined };

export interface IntentWal {
  run(params: WalRunParams): Promise<WalRunResult>;
}
