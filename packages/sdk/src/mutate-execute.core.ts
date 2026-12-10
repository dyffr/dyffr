import { projectPred } from "@dyffr/codec";
import type {
  EntityRecord,
  FramePayload,
  IntentStore,
  MutateOutcome,
  TransportInvocationInput,
  TransportInvocationResult,
} from "@dyffr/contracts";
import { createIntentWal, formatAmbiguousFrame } from "@dyffr/wal";
import { conflictResult } from "./mutate.types";
import { failResult, isNotModified } from "./query-pipeline.core";
import type { MutateExecuteEnv } from "./sdk.types";

function ambiguousResult(input: TransportInvocationInput, opId: string, hint: string): TransportInvocationResult {
  return {
    outcome: "AMBIGUOUS_COMMIT",
    exitCode: 6,
    frame: formatAmbiguousFrame(opId),
    error: { code: "AMBIGUOUS_COMMIT", retryable: false, trace_id: input.traceId, op_id: input.sync.opId, hint },
  };
}

type UnifiedOutcome =
  | { readonly kind: "committed"; readonly frame: FramePayload }
  | { readonly kind: "cas_conflict"; readonly frame: FramePayload; readonly actualCas?: string | undefined }
  | { readonly kind: "rejected"; readonly code: string; readonly message: string; readonly retryable: boolean }
  | { readonly kind: "ambiguous"; readonly opId: string; readonly hint: string };

function mapOutcomeToResult(input: TransportInvocationInput, ifCas: string | undefined, res: UnifiedOutcome): TransportInvocationResult {
  if (res.kind === "committed") return { outcome: "OK", exitCode: 0, frame: res.frame };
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
): Promise<TransportInvocationResult> {
  const wal = createIntentWal({ protocolVer: env.ctx.config.version, leaseTtlMs: env.ctx.config.wal?.leaseTtlMs });
  const walRes = await wal.run({
    store: intents,
    scope: env.scope,
    opId,
    expectedCas: env.ifTok?.cas ?? null,
    execute: executeMutate,
    reconcile: reconcileMutate,
    renderCommitted: (c) => renderPost(c.entities, c.cas),
    renderConflict: (c) => renderPost(c.entities, c.actualCas ?? ""),
  });
  if (walRes.status === "committed") return mapOutcomeToResult(env.input, env.ifTok?.cas, { kind: "committed", frame: walRes.frame });
  if (walRes.status === "cas_conflict") {
    return conflictResult("CAS_CONFLICT", env.input.traceId, undefined, walRes.frame, env.ifTok?.cas, walRes.actualCas);
  }
  if (walRes.status === "rejected") return mapOutcomeToResult(env.input, env.ifTok?.cas, { kind: "rejected", ...walRes });
  return mapOutcomeToResult(env.input, env.ifTok?.cas, { kind: "ambiguous", opId: walRes.opId, hint: "reconcile or cold read" });
}

async function runDirectMutate<TEntity extends EntityRecord, TArgs extends EntityRecord>(
  env: MutateExecuteEnv<TEntity, TArgs>,
  executeMutate: () => Promise<MutateOutcome>,
  renderPost: (entities: readonly EntityRecord[] | undefined, cas: string) => Promise<FramePayload>,
): Promise<TransportInvocationResult> {
  const direct = await executeMutate();
  if (direct.kind === "committed") {
    return mapOutcomeToResult(env.input, env.ifTok?.cas, { kind: "committed", frame: await renderPost(direct.entities, direct.cas) });
  }
  if (direct.kind === "cas_conflict") {
    const frame = await renderPost(direct.entities, direct.actualCas ?? "");
    return mapOutcomeToResult(env.input, env.ifTok?.cas, { kind: "cas_conflict", frame, actualCas: direct.actualCas });
  }
  if (direct.kind === "rejected") return mapOutcomeToResult(env.input, env.ifTok?.cas, direct);
  return mapOutcomeToResult(env.input, env.ifTok?.cas, { kind: "ambiguous", opId: env.input.sync.opId ?? "unknown", hint: direct.message });
}

export async function executeCommittedMutate<TEntity extends EntityRecord, TArgs extends EntityRecord>(
  env: MutateExecuteEnv<TEntity, TArgs>,
): Promise<TransportInvocationResult> {
  const renderPost = async (entities: readonly EntityRecord[] | undefined, cas: string): Promise<FramePayload> => {
    let finalEntities = entities;
    if (finalEntities === undefined) {
      const snap = await env.queryAcc.fetch(env.readFilters);
      finalEntities = isNotModified(snap) ? [] : snap.entities;
    }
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
    const frame = env.codec.frame({
      scope: env.scope,
      prev,
      curr: { state: currState, cas, entities: finalEntities },
      view: { fields: env.input.sync.fields, budget: env.input.sync.budget, after: env.input.sync.after, format: env.input.sync.format },
    });
    const store = env.ctx.config.store;
    if (store !== undefined) {
      await store.baselines.putBaseline({
        protocolVer: env.ctx.config.version,
        scope: env.scope,
        stateDigest: currState,
        cas,
        entities: finalEntities.map((e) => projectPred(env.queryAcc.policy, e, env.crypto)),
      });
    }
    return frame;
  };
  const executeMutate = (): Promise<MutateOutcome> =>
    env.def.run({ args: env.args, cas: env.ifTok?.cas ?? null, opId: env.input.sync.opId ?? null });
  const reconcileMutate = async (opId: string): Promise<MutateOutcome | null> => {
    if (env.def.reconcile === undefined) return null;
    const snap = await env.def.reconcile({ opId });
    return snap !== null ? { kind: "committed", cas: snap.cas, entities: snap.entities } : null;
  };
  const intents = env.ctx.config.store?.intents ?? null;
  const opId = env.input.sync.opId;
  if (env.caps.wal && intents !== null && opId !== undefined) {
    return runWalMutate(env, intents, opId, executeMutate, reconcileMutate, renderPost);
  }
  return runDirectMutate(env, executeMutate, renderPost);
}
