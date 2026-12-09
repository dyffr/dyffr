import type {
  EntityRecord,
  FramePayload,
  IntentStore,
  MutateOutcome,
  TransportInvocationInput,
  TransportInvocationResult,
} from "@dyffr/contracts";
import { createIntentWal, formatAmbiguousFrame } from "@dyffr/wal";
import { conflictResult, hasNotModified } from "./mutate.types";
import type { MutateExecuteEnv } from "./sdk.types";

function ambiguousResult(input: TransportInvocationInput, opId: string, hint: string): TransportInvocationResult {
  return {
    outcome: "AMBIGUOUS_COMMIT",
    exitCode: 6,
    frame: formatAmbiguousFrame(opId),
    error: { code: "AMBIGUOUS_COMMIT", retryable: false, trace_id: input.traceId, op_id: input.sync.opId, hint },
  };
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
  if (walRes.status === "committed") return { outcome: "OK", exitCode: 0, frame: walRes.frame };
  if (walRes.status === "cas_conflict") {
    return conflictResult("CAS_CONFLICT", env.input.traceId, undefined, walRes.frame, env.ifTok?.cas, walRes.actualCas);
  }
  if (walRes.status === "rejected") return env.helpers.failResult(walRes.code, walRes.message, env.input.traceId, walRes.retryable);
  return ambiguousResult(env.input, walRes.opId, "reconcile or cold read");
}

async function runDirectMutate<TEntity extends EntityRecord, TArgs extends EntityRecord>(
  env: MutateExecuteEnv<TEntity, TArgs>,
  executeMutate: () => Promise<MutateOutcome>,
  renderPost: (entities: readonly EntityRecord[] | undefined, cas: string) => Promise<FramePayload>,
): Promise<TransportInvocationResult> {
  const direct = await executeMutate();
  if (direct.kind === "committed") return { outcome: "OK", exitCode: 0, frame: await renderPost(direct.entities, direct.cas) };
  if (direct.kind === "cas_conflict") {
    const frame = await renderPost(direct.entities, direct.actualCas ?? "");
    return conflictResult("CAS_CONFLICT", env.input.traceId, undefined, frame, env.ifTok?.cas, direct.actualCas);
  }
  if (direct.kind === "rejected") return env.helpers.failResult(direct.code, direct.message, env.input.traceId, direct.retryable);
  return ambiguousResult(env.input, env.input.sync.opId ?? "unknown", direct.message);
}

export async function executeCommittedMutate<TEntity extends EntityRecord, TArgs extends EntityRecord>(
  env: MutateExecuteEnv<TEntity, TArgs>,
): Promise<TransportInvocationResult> {
  const renderPost = async (entities: readonly EntityRecord[] | undefined, cas: string): Promise<FramePayload> => {
    let finalEntities = entities;
    if (finalEntities === undefined) {
      const snap = await env.queryAcc.fetch({});
      finalEntities = hasNotModified(snap) ? [] : snap.entities;
    }
    const currState = env.codec.hashState(env.ctx.config.version, finalEntities);
    const prev =
      env.prevEntry !== null && env.ifTok !== null
        ? { state: env.prevEntry.stateDigest, cas: env.prevEntry.cas, entities: env.prevEntry.entities, viewSig: env.ifTok.viewSig }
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
        entities: finalEntities,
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
