import { type FrameResult, encodeCanonicalCbor } from "@dyffr/codec";
import {
  DyffrDomainError,
  type EntityRecord,
  type FramePayload,
  type IntentStore,
  type JsonObject,
  type MutateOutcome,
  type TransportInvocationInput,
  type TransportInvocationResult,
  ViewSigError,
  blake3Digest,
  encodeBase64Url,
} from "@dyffr/contracts";
import { formatViewSig, parseToken } from "@dyffr/viewsig";
import { createIntentWal, formatAmbiguousFrame } from "@dyffr/wal";
import { conflictResult } from "./mutate.types";
import { failResult, isNotModified, normalizeCanonicalJson, resolveViewOptionsFromToken } from "./query-pipeline.core";
import { persistQueryMetaAndBaseline } from "./query-steps.core";
import type { MutateExecuteEnv } from "./sdk.types";

type CasConflictError = Error & { readonly code: string; readonly actual?: string };

function hasConflictCode(err: Error): err is CasConflictError {
  return "code" in err;
}

function extractThrownCasConflict(err: Error): MutateOutcome | null {
  if (err instanceof ViewSigError && err.code === "CAS_CONFLICT") {
    return { kind: "cas_conflict", actualCas: err.details.actual };
  }
  if (hasConflictCode(err) && err.code === "CAS_CONFLICT") {
    return { kind: "cas_conflict", actualCas: typeof err.actual === "string" ? err.actual : undefined };
  }
  return null;
}

function ambiguousResult(input: TransportInvocationInput, opId: string, hint: string): TransportInvocationResult {
  return {
    outcome: "AMBIGUOUS_COMMIT",
    exitCode: 6,
    frame: formatAmbiguousFrame(opId),
    error: { code: "AMBIGUOUS_COMMIT", retryable: false, trace_id: input.traceId, op_id: input.sync.opId, hint },
  };
}

type UnifiedOutcome =
  | { readonly kind: "committed"; readonly frame: FramePayload; readonly renderEntities?: readonly JsonObject[] | undefined }
  | { readonly kind: "cas_conflict"; readonly frame: FramePayload; readonly actualCas?: string | undefined }
  | { readonly kind: "rejected"; readonly code: string; readonly message: string; readonly retryable: boolean }
  | { readonly kind: "ambiguous"; readonly opId: string; readonly hint: string };

async function resolvePostEntities<TEntity extends EntityRecord, TArgs extends EntityRecord>(
  env: MutateExecuteEnv<TEntity, TArgs>,
  entities: readonly EntityRecord[] | undefined,
  cas: string,
): Promise<{ readonly entities: readonly EntityRecord[]; readonly cas: string }> {
  if (entities !== undefined) return { entities, cas };
  const snap = await env.queryAcc.fetch(env.readFilters);
  if (isNotModified(snap)) return { entities: [], cas };
  return { entities: snap.entities, cas: cas.length === 0 ? snap.cas : cas };
}

function issuedViewSig(frame: FrameResult): ReturnType<typeof parseToken>["viewSig"] {
  if (frame.token === null) return null;
  try {
    return parseToken(frame.token).viewSig;
  } catch {
    return null;
  }
}

function mapOutcomeToResult(input: TransportInvocationInput, ifCas: string | undefined, res: UnifiedOutcome): TransportInvocationResult {
  if (res.kind === "committed") return { outcome: "OK", exitCode: 0, frame: res.frame, renderEntities: res.renderEntities };
  if (res.kind === "cas_conflict") return conflictResult("CAS_CONFLICT", input.traceId, undefined, res.frame, ifCas, res.actualCas);
  if (res.kind === "rejected") return failResult(res.code, res.message, input.traceId, res.retryable);
  return ambiguousResult(input, res.opId, res.hint);
}

async function runWalMutate<TEntity extends EntityRecord, TArgs extends EntityRecord>(
  env: MutateExecuteEnv<TEntity, TArgs>,
  intents: IntentStore,
  opId: string,
  executeMutate: () => Promise<MutateOutcome>,
  reconcileMutate: (opId: string) => Promise<MutateOutcome | null>,
  renderPost: (entities: readonly EntityRecord[] | undefined, cas: string) => Promise<FramePayload>,
  getRenderEntities: () => readonly JsonObject[] | undefined,
): Promise<TransportInvocationResult> {
  const wal = createIntentWal({ protocolVer: env.ctx.config.version, leaseTtlMs: env.ctx.config.wal?.leaseTtlMs });
  const intentHash = encodeBase64Url(
    blake3Digest(
      encodeCanonicalCbor([
        env.ctx.config.version,
        env.input.command,
        env.scope,
        env.def.targetKey(env.args),
        normalizeCanonicalJson(env.args),
      ]),
      16,
    ),
  );
  const walRes = await wal.run({
    store: intents,
    scope: env.scope,
    opId,
    expectedCas: env.ifTok?.cas ?? null,
    intentHash,
    execute: executeMutate,
    reconcile: reconcileMutate,
    renderCommitted: (c) => renderPost(c.entities, c.cas),
    renderConflict: (c) => renderPost(c.entities, c.actualCas ?? ""),
  });
  if (walRes.status === "committed") {
    return mapOutcomeToResult(env.input, env.ifTok?.cas, {
      kind: "committed",
      frame: walRes.frame,
      renderEntities: getRenderEntities(),
    });
  }
  if (walRes.status === "cas_conflict") {
    return conflictResult("CAS_CONFLICT", env.input.traceId, undefined, walRes.frame, env.ifTok?.cas, walRes.actualCas);
  }
  if (walRes.status === "rejected") return mapOutcomeToResult(env.input, env.ifTok?.cas, { kind: "rejected", ...walRes });
  return mapOutcomeToResult(env.input, env.ifTok?.cas, { kind: "ambiguous", opId: walRes.opId, hint: "reconcile or cold read" });
}

async function runDirectMutate<TEntity extends EntityRecord, TArgs extends EntityRecord>(
  env: MutateExecuteEnv<TEntity, TArgs>,
  executeMutate: () => Promise<MutateOutcome>,
  renderPost: (entities: readonly EntityRecord[] | undefined, cas: string) => Promise<FrameResult>,
): Promise<TransportInvocationResult> {
  const direct = await executeMutate();
  if (direct.kind === "committed") {
    const rendered = await renderPost(direct.entities, direct.cas);
    return mapOutcomeToResult(env.input, env.ifTok?.cas, { kind: "committed", frame: rendered, renderEntities: rendered.renderEntities });
  }
  if (direct.kind === "cas_conflict") {
    if ((direct.actualCas ?? "").length === 0 && direct.entities === undefined) {
      return conflictResult("CAS_CONFLICT", env.input.traceId, undefined, undefined, env.ifTok?.cas, direct.actualCas);
    }
    const frame = await renderPost(direct.entities, direct.actualCas ?? "");
    return mapOutcomeToResult(env.input, env.ifTok?.cas, { kind: "cas_conflict", frame, actualCas: direct.actualCas });
  }
  if (direct.kind === "rejected") return mapOutcomeToResult(env.input, env.ifTok?.cas, direct);
  return mapOutcomeToResult(env.input, env.ifTok?.cas, { kind: "ambiguous", opId: env.input.sync.opId ?? "unknown", hint: direct.message });
}

export async function executeCommittedMutate<TEntity extends EntityRecord, TArgs extends EntityRecord>(
  env: MutateExecuteEnv<TEntity, TArgs>,
): Promise<TransportInvocationResult> {
  let lastRenderEntities: readonly JsonObject[] | undefined;
  const renderPost = async (entities: readonly EntityRecord[] | undefined, cas: string, persistBaseline: boolean): Promise<FrameResult> => {
    const resolved = await resolvePostEntities(env, entities, cas);
    const finalEntities = resolved.entities;
    const finalCas = resolved.cas;
    if (finalCas.length === 0) throw new DyffrDomainError("SdkPipelineError", "INVALID_STATE", "Missing CAS for post-mutation frame");
    const currState = env.codec.hashState(env.ctx.config.version, finalEntities);
    const prev =
      env.prevEntry !== null && env.ifTok !== null
        ? {
            state: env.prevEntry.stateDigest,
            cas: env.prevEntry.cas,
            entities: env.prevEntry.entities,
            viewSig: env.ifTok.viewSig,
            alreadyProjected: true,
          }
        : null;
    const store = env.ctx.config.store;
    const existingMeta =
      env.meta ??
      (store !== undefined && env.queryAcc.hooks.resolveScopeMeta === undefined
        ? await store.baselines.getScopeMeta(env.ctx.config.version, env.scope)
        : null);
    const view = resolveViewOptionsFromToken(env.queryAcc.policy, env.ifTok, existingMeta, env.input.sync, env.queryAcc.priority);
    const frame = env.codec.frame({
      scope: env.scope,
      prev,
      curr: { state: currState, cas: finalCas, entities: finalEntities },
      view,
    });
    lastRenderEntities = frame.renderEntities;
    if (persistBaseline && store !== undefined) {
      const issuedSig = issuedViewSig(frame);
      await persistQueryMetaAndBaseline({
        ctx: { ...env.ctx, policy: env.queryAcc.policy },
        scope: env.scope,
        command: existingMeta?.command ?? env.input.command,
        filters: existingMeta?.canonical_filters ?? env.readFilters,
        authzId: existingMeta?.authz_identity ?? "",
        schemaHash: existingMeta?.schema_hash ?? env.codec.schemaHash,
        currState,
        cas: finalCas,
        entities: finalEntities,
        crypto: env.crypto,
        meta: existingMeta,
        fieldsEntry: frame.fieldsEntry,
        viewSigStr: issuedSig !== null ? formatViewSig(issuedSig) : "",
      });
    }
    return frame;
  };
  const executeMutate = async (): Promise<MutateOutcome> => {
    try {
      return await env.def.run({ args: env.args, cas: env.ifTok?.cas ?? null, opId: env.input.sync.opId ?? null });
    } catch (err) {
      if (err instanceof Error) {
        const conflict = extractThrownCasConflict(err);
        if (conflict !== null) return conflict;
      }
      throw err;
    }
  };
  const reconcileMutate = async (opId: string): Promise<MutateOutcome | null> => {
    if (env.def.reconcile === undefined) return null;
    const snap = await env.def.reconcile({ opId });
    return snap !== null ? { kind: "committed", cas: snap.cas, entities: snap.entities } : null;
  };
  const intents = env.ctx.config.store?.intents ?? null;
  const opId = env.input.sync.opId;
  if (env.caps.wal && intents !== null && opId !== undefined) {
    return runWalMutate(
      env,
      intents,
      opId,
      executeMutate,
      reconcileMutate,
      (entities, cas) => renderPost(entities, cas, cas.length > 0 && entities !== undefined),
      () => lastRenderEntities,
    );
  }
  return runDirectMutate(env, executeMutate, (entities, cas) => renderPost(entities, cas, true));
}
