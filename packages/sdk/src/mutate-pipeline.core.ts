import { type CodecInstance, validateWithSchema } from "@dyffr/codec";
import {
  type BaselineEntry,
  type CryptoProvider,
  type EntityRecord,
  type JsonObject,
  type ParsedToken,
  type PrecondStatus,
  type ScopeMetadata,
  type TransportInvocationInput,
  type TransportInvocationResult,
  type TransportProgressEvent,
  ViewSigError,
} from "@dyffr/contracts";
import { GateError, waitForGate } from "@dyffr/gate";
import { assertScopeCompatible, assertVisible, createFieldsRegistry, parseToken } from "@dyffr/viewsig";
import { conflictResult, hasNotModified } from "./mutate.types";
import type { MutateHandlerDef, MutateHelpers, MutateStep, PipelineContext, RegisteredQueryAccessor } from "./sdk.types";

export async function runGateStep<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  queryAcc: RegisteredQueryAccessor,
  codec: CodecInstance<EntityRecord>,
  crypto: CryptoProvider,
  readScope: string,
  input: TransportInvocationInput,
  helpers: MutateHelpers,
  onProgress?: (event: TransportProgressEvent) => void,
): Promise<TransportInvocationResult | null> {
  if (input.sync.until === undefined) return null;
  try {
    const gateRes = await waitForGate(
      {
        scope: readScope,
        expr: input.sync.until,
        timeoutMs: input.sync.timeoutMs ?? 30_000,
        policy: queryAcc.policy,
        crypto,
        poll: async () => {
          const snap = await queryAcc.fetch({});
          return hasNotModified(snap) ? { entities: [], cas: "" } : snap;
        },
        onProgress,
      },
      ctx.config.gate,
    );
    if (gateRes.satisfied) return null;
    const state = codec.hashState(ctx.config.version, gateRes.entities);
    const frame = codec.frame({
      scope: readScope,
      prev: null,
      curr: { state, cas: gateRes.cas, entities: gateRes.entities },
      view: { format: input.sync.format },
    });
    const hint = `Timed out waiting for ${input.sync.until}`;
    return {
      outcome: "GATE_TIMEOUT",
      exitCode: 5,
      frame,
      renderEntities: frame.renderEntities,
      error: { code: "GATE_TIMEOUT", retryable: true, trace_id: input.traceId, hint },
    };
  } catch (err) {
    if (err instanceof GateError) return helpers.failResult(err.code, err.message, input.traceId, err.retryable);
    throw err;
  }
}

export async function checkVisibilityAndCas<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  queryAcc: RegisteredQueryAccessor,
  codec: CodecInstance<EntityRecord>,
  ifTok: ParsedToken,
  scope: string,
  prevEntry: BaselineEntry | null,
  targetKey: string,
  requiredFields: readonly string[],
  meta: ScopeMetadata | null,
  input: TransportInvocationInput,
): Promise<TransportInvocationResult | null> {
  if (ifTok.viewSig === null) return null;
  const registry = createFieldsRegistry(meta?.known_fields);
  try {
    const sliceInWindow = (entities: readonly EntityRecord[]): boolean =>
      codec
        .slice({ entities, viewSig: ifTok.viewSig, priority: queryAcc.priority, fieldsRegistry: registry })
        .some((e) => e[queryAcc.policy.keyField] === targetKey);
    let inWindow: boolean | undefined;
    if (queryAcc.hooks.assertVisibility !== undefined) {
      inWindow = await queryAcc.hooks.assertVisibility(scope, ifTok.viewSig, [targetKey]);
    } else if (prevEntry !== null) {
      inWindow = sliceInWindow(prevEntry.entities);
    } else {
      const keys = [targetKey, ifTok.viewSig.afterKey, ifTok.viewSig.cutKey].filter((k): k is string => k !== undefined);
      const live = await queryAcc.fetch({}, keys);
      if (!hasNotModified(live)) {
        if (live.cas !== ifTok.cas) {
          const div = codec.frame({
            scope,
            prev: null,
            curr: { state: codec.hashState(ctx.config.version, live.entities), cas: live.cas, entities: live.entities },
            view: { format: input.sync.format },
          });
          return conflictResult("CAS_CONFLICT", input.traceId, undefined, div, ifTok.cas, live.cas);
        }
        inWindow = sliceInWindow(live.entities);
      }
    }
    assertVisible(queryAcc.policy, ifTok.viewSig, { targetKey, requiredFields, fieldsRegistry: registry, inWindow });
    return null;
  } catch (err) {
    const code = err instanceof ViewSigError ? err.code : "HIDDEN_TARGET";
    return conflictResult(code, input.traceId, err instanceof Error ? err.message : undefined);
  }
}

export async function runPlanMode(
  queryAcc: RegisteredQueryAccessor,
  codec: CodecInstance<EntityRecord>,
  ifTok: ParsedToken | null,
  prevEntry: BaselineEntry | null,
  targetKey: string,
  format: TransportInvocationInput["sync"]["format"],
): Promise<TransportInvocationResult> {
  const live = await queryAcc.fetch({}, [targetKey]);
  let currEntities: readonly EntityRecord[];
  let liveCas: string | null;
  if (hasNotModified(live)) {
    currEntities = prevEntry !== null ? prevEntry.entities : [];
    liveCas = ifTok !== null ? ifTok.cas : null;
  } else {
    currEntities = live.entities;
    liveCas = live.cas;
  }
  let precond: PrecondStatus;
  if (ifTok === null) {
    precond = "unverified";
  } else if (liveCas === ifTok.cas) {
    precond = "ok";
  } else {
    precond = "stale";
  }
  const planFrame = codec.framePlan({ precond, cas: liveCas, curr: currEntities, next: currEntities, view: { format } });
  return { outcome: "OK", exitCode: 0, frame: planFrame, renderEntities: planFrame.renderEntities };
}

export async function resolveMutateRequest<TEntity extends EntityRecord, TArgs extends EntityRecord>(
  def: MutateHandlerDef<TEntity, TArgs>,
  queryRegistry: ReadonlyMap<string, RegisteredQueryAccessor>,
  input: TransportInvocationInput,
  helpers: MutateHelpers,
): Promise<MutateStep<{ readonly args: TArgs; readonly queryAcc: RegisteredQueryAccessor }>> {
  const parsedArgs = await validateWithSchema(def.args, input.args);
  if (parsedArgs.issues !== undefined) {
    return { error: helpers.failResult("INVALID_ARGS", parsedArgs.issues[0]?.message ?? "Invalid mutation args", input.traceId) };
  }
  if (!input.sync.plan && (def.requireOpId ?? false) && (input.sync.opId === undefined || input.sync.opId.length === 0)) {
    return { error: helpers.failResult("MISSING_OP_ID", `Command "${input.command}" requires --op-id`, input.traceId) };
  }
  const queryAcc = queryRegistry.get(def.readScope);
  if (queryAcc === undefined) {
    return { error: helpers.failResult("INVALID_POLICY", `Unknown readScope "${def.readScope}"`, input.traceId) };
  }
  return { value: { args: parsedArgs.value, queryAcc } };
}

export function resolveIfToken(input: TransportInvocationInput, helpers: MutateHelpers): MutateStep<ParsedToken | null> {
  if (input.sync.ifState === undefined) return { value: null };
  try {
    return { value: parseToken(input.sync.ifState) };
  } catch (err) {
    const code = err instanceof ViewSigError ? err.code : "INVALID_TOKEN";
    return { error: helpers.failResult(code, "Invalid --if-state token", input.traceId) };
  }
}

export async function assertTokenScope(
  ifTok: ParsedToken,
  defaultReadScope: string,
  writeScopeFilters: JsonObject,
  authzId: string,
  schemaHash: string,
  resolveScopeMeta: (s: string) => Promise<ScopeMetadata | null>,
  traceId: string,
): Promise<TransportInvocationResult | null> {
  try {
    await assertScopeCompatible({
      tokenScope: ifTok.scope,
      defaultReadScope,
      expectedWriteScopeFilters: writeScopeFilters,
      expectedAuthzIdentity: authzId,
      expectedSchemaHash: schemaHash,
      resolveScopeMeta,
    });
    return null;
  } catch (err) {
    const code = err instanceof ViewSigError ? err.code : "SCOPE_MISMATCH";
    return conflictResult(code, traceId, err instanceof Error ? err.message : undefined);
  }
}

export async function loadIfBaseline<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  ifTok: ParsedToken,
  scope: string,
  resolveScopeMeta: (s: string) => Promise<ScopeMetadata | null>,
): Promise<{ readonly meta: ScopeMetadata | null; readonly prevEntry: BaselineEntry | null }> {
  const meta = await resolveScopeMeta(scope);
  const store = ctx.config.store;
  const prevEntry = store !== undefined ? await store.baselines.getBaseline(ctx.config.version, scope, ifTok.state) : null;
  return { meta, prevEntry };
}
