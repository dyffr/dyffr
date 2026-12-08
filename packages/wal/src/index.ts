import { DyffrDomainError, type EntityRecord, type ProtocolVersion, UnimplementedError } from "@dyffr/codec";
import type { IntentRecord, IntentStore } from "@dyffr/store";
import type { ViewSigErrorCode } from "@dyffr/viewsig";

export type WalErrorCode = "MISSING_OP_ID" | "EXPIRED_AMBIGUOUS" | "AMBIGUOUS_COMMIT" | ViewSigErrorCode;

export class WalError extends DyffrDomainError<WalErrorCode> {
  public readonly opId: string;

  public constructor(code: WalErrorCode, opId: string, message: string, retryable = false) {
    super("WalError", code, message, retryable);
    this.opId = opId;
  }
}

export interface WalConfig {
  readonly leaseTtlMs?: number | undefined;
  readonly protocolVer?: ProtocolVersion | undefined;
}

export type MutateOutcome =
  | { readonly kind: "committed"; readonly cas: string; readonly entities?: readonly EntityRecord[] | undefined }
  | { readonly kind: "cas_conflict"; readonly actualCas?: string | undefined; readonly entities?: readonly EntityRecord[] | undefined }
  | { readonly kind: "rejected"; readonly code: string; readonly message: string; readonly retryable: boolean }
  | { readonly kind: "ambiguous"; readonly message: string };

export interface WalRenderResult {
  readonly text: string;
  readonly json: string;
  readonly token: string | null;
}

export interface WalRunParams {
  readonly store: IntentStore;
  readonly scope: string;
  readonly opId: string;
  readonly expectedCas: string | null;
  readonly execute: () => Promise<MutateOutcome>;
  readonly reconcile: (opId: string) => Promise<MutateOutcome | null>;
  readonly renderCommitted: (outcome: Extract<MutateOutcome, { readonly kind: "committed" }>) => Promise<WalRenderResult>;
  readonly renderConflict?: ((outcome: Extract<MutateOutcome, { readonly kind: "cas_conflict" }>) => Promise<WalRenderResult>) | undefined;
}

export type WalRunResult =
  | {
      readonly status: "committed";
      readonly text: string;
      readonly json: string;
      readonly token: string | null;
      readonly replayed: boolean;
    }
  | {
      readonly status: "cas_conflict";
      readonly actualCas?: string | undefined;
      readonly entities?: readonly EntityRecord[] | undefined;
      readonly text?: string | undefined;
      readonly json?: string | undefined;
      readonly token?: string | null | undefined;
    }
  | { readonly status: "rejected"; readonly code: string; readonly message: string; readonly retryable: boolean }
  | { readonly status: "ambiguous"; readonly opId: string; readonly message: string; readonly lastRecord?: IntentRecord | undefined };

export interface IntentWal {
  run(params: WalRunParams): Promise<WalRunResult>;
}

export function createIntentWal(_config?: WalConfig): IntentWal {
  throw new UnimplementedError("createIntentWal");
}
