import {
  type FramePayload,
  type IntentRecord,
  type MutateOutcome,
  PROTOCOL_VERSION,
  type ProtocolVersion,
  type TransportFrameKind,
  ViewSigError,
  isJsonObject,
  parseJsonValue,
} from "@dyffr/contracts";
import { type IntentWal, type WalConfig, WalError, type WalRunParams, type WalRunResult } from "./wal.types";

type CasConflictError = Error & { readonly code: string; readonly actual?: string };

function hasConflictCode(err: Error): err is CasConflictError {
  return "code" in err;
}

function extractThrownCasActual(err: Error): string | null {
  if (err instanceof ViewSigError && err.code === "CAS_CONFLICT") return err.details.actual ?? "";
  if (hasConflictCode(err) && err.code === "CAS_CONFLICT") {
    return typeof err.actual === "string" ? err.actual : "";
  }
  return null;
}

async function handleTerminalOutcome(params: WalRunParams, ver: ProtocolVersion, outcome: MutateOutcome): Promise<WalRunResult> {
  switch (outcome.kind) {
    case "committed": {
      try {
        const frame = await params.renderCommitted(outcome);
        await params.store.finalizeIntent(ver, params.scope, params.opId, {
          status: "COMMITTED",
          resultFrameText: frame.text,
          resultFrameJson: frame.json,
          resultToken: frame.token,
        });
        return { status: "committed", frame, replayed: false };
      } catch {
        return { status: "ambiguous", opId: params.opId, message: "Post-commit baseline render failed" };
      }
    }
    case "cas_conflict": {
      let frame: FramePayload | undefined;
      if (params.renderConflict !== undefined) {
        try {
          frame = await params.renderConflict(outcome);
        } catch {
          frame = undefined;
        }
      }
      await params.store.finalizeIntent(ver, params.scope, params.opId, {
        status: "ABORTED",
        errorCode: "CAS_CONFLICT",
        errorMessage: "CAS conflict",
        errorRetryable: true,
        actualCas: outcome.actualCas,
        resultFrameText: frame?.text,
        resultFrameJson: frame?.json,
        resultToken: frame?.token,
      });
      return { status: "cas_conflict", actualCas: outcome.actualCas, entities: outcome.entities, frame };
    }
    case "rejected": {
      await params.store.finalizeIntent(ver, params.scope, params.opId, {
        status: "ABORTED",
        errorCode: outcome.code,
        errorMessage: outcome.message,
        errorRetryable: outcome.retryable,
      });
      return { status: "rejected", code: outcome.code, message: outcome.message, retryable: outcome.retryable };
    }
    case "ambiguous":
      return { status: "ambiguous", opId: params.opId, message: outcome.message };
  }
}

async function reconcileExistingIntent(params: WalRunParams, ver: ProtocolVersion, existing: IntentRecord): Promise<WalRunResult> {
  let reconciled: MutateOutcome | null = null;
  try {
    reconciled = await params.reconcile(params.opId);
  } catch {
    return { status: "ambiguous", opId: params.opId, message: "Reconcile error", lastRecord: existing };
  }
  if (reconciled !== null) return handleTerminalOutcome(params, ver, reconciled);
  if (existing.status === "PENDING") {
    if (Date.now() < existing.leaseExpiresAtMs) {
      return { status: "ambiguous", opId: params.opId, message: "Intent lease active", lastRecord: existing };
    }
    await params.store.finalizeIntent(ver, params.scope, params.opId, { status: "EXPIRED_AMBIGUOUS" });
  }
  return { status: "ambiguous", opId: params.opId, message: "Unresolved expired intent", lastRecord: existing };
}

function extractFrameKind(json: string | undefined): TransportFrameKind {
  const parsed = json !== undefined ? parseJsonValue(json) : null;
  const k = parsed !== null && isJsonObject(parsed) ? parsed["kind"] : undefined;
  return k === "snapshot" || k === "delta" || k === "unchanged" || k === "plan" || k === "ambiguous" ? k : "delta";
}

function committedReplayFrame(existing: IntentRecord): FramePayload {
  return {
    kind: extractFrameKind(existing.resultFrameJson),
    token: existing.resultToken ?? null,
    text: existing.resultFrameText ?? "",
    json: existing.resultFrameJson ?? "{}",
  };
}

function conflictReplayFrame(existing: IntentRecord): FramePayload | undefined {
  if (existing.resultFrameText === undefined) return undefined;
  return {
    kind: extractFrameKind(existing.resultFrameJson),
    token: existing.resultToken ?? null,
    text: existing.resultFrameText,
    json: existing.resultFrameJson ?? "{}",
  };
}

function abortedReplayResult(existing: IntentRecord): WalRunResult {
  if (existing.errorCode === "CAS_CONFLICT") {
    return { status: "cas_conflict", actualCas: existing.actualCas, frame: conflictReplayFrame(existing) };
  }
  return {
    status: "rejected",
    code: existing.errorCode ?? "ABORTED",
    message: existing.errorMessage ?? "Aborted intent replay",
    retryable: existing.errorRetryable ?? false,
  };
}

async function replayOrReconcile(params: WalRunParams, ver: ProtocolVersion): Promise<WalRunResult> {
  let existing: IntentRecord | null;
  try {
    existing = await params.store.getIntent(ver, params.scope, params.opId);
  } catch {
    return { status: "ambiguous", opId: params.opId, message: "Corrupt intent record" };
  }
  if (existing === null) return { status: "ambiguous", opId: params.opId, message: "Missing duplicate intent record" };
  if (existing.expectedCas !== params.expectedCas) {
    return {
      status: "rejected",
      code: "OP_ID_CONFLICT",
      message: `op-id "${params.opId}" reused with mismatched expected CAS`,
      retryable: false,
    };
  }
  if (existing.intentHash !== undefined && params.intentHash !== undefined && existing.intentHash !== params.intentHash) {
    return {
      status: "rejected",
      code: "OP_ID_CONFLICT",
      message: `op-id "${params.opId}" reused with mismatched command arguments`,
      retryable: false,
    };
  }
  if (existing.status === "COMMITTED") return { status: "committed", frame: committedReplayFrame(existing), replayed: true };
  if (existing.status === "ABORTED") return abortedReplayResult(existing);
  return reconcileExistingIntent(params, ver, existing);
}

export function createIntentWalCore(config?: WalConfig): IntentWal {
  const ver = config?.protocolVer ?? PROTOCOL_VERSION;
  const leaseTtlMs = config?.leaseTtlMs ?? 30_000;
  return {
    run: async (params: WalRunParams): Promise<WalRunResult> => {
      if (params.opId.length === 0) throw new WalError("MISSING_OP_ID", params.opId, "Mutation requires --op-id");
      const inserted = await params.store.putIntentPending({
        protocolVer: ver,
        scope: params.scope,
        opId: params.opId,
        status: "PENDING",
        expectedCas: params.expectedCas,
        intentHash: params.intentHash,
        leaseExpiresAtMs: Date.now() + leaseTtlMs,
      });
      if (!inserted) return replayOrReconcile(params, ver);
      let outcome: MutateOutcome;
      try {
        outcome = await params.execute();
      } catch (err) {
        if (err instanceof Error) {
          const actualCas = extractThrownCasActual(err);
          if (actualCas !== null) {
            return handleTerminalOutcome(params, ver, { kind: "cas_conflict", actualCas: actualCas.length > 0 ? actualCas : undefined });
          }
        }
        return { status: "ambiguous", opId: params.opId, message: "Mutation execution failed before response" };
      }
      return handleTerminalOutcome(params, ver, outcome);
    },
  };
}

export function formatAmbiguousFrameCore(opId: string): FramePayload {
  return {
    kind: "ambiguous",
    token: null,
    text: `?! ${opId}`,
    json: JSON.stringify({ token: null, kind: "ambiguous", op_id: opId }),
  };
}
