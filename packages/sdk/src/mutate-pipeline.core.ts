import { type CodecInstance, projectCas, validateWithSchema } from "@dyffr/codec";
import {
  type BaselineEntry,
  type CryptoProvider,
  type EntityRecord,
  type JsonObject,
  type ParsedToken,
  type PrecondStatus,
  type ProtocolVersion,
  type ScopeMetadata,
  type TransportInvocationInput,
  type TransportInvocationResult,
  type TransportProgressEvent,
  ViewSigError,
  jsonValuesEqual,
} from "@dyffr/contracts";
import { GateError, waitForGate } from "@dyffr/gate";
import { assertScopeCompatible, assertVisible, createFieldsRegistry, parseToken } from "@dyffr/viewsig";
import { conflictResult } from "./mutate.types";
import { failResult, isNotModified } from "./query-pipeline.core";
import type { MutateHandlerDef, MutateStep, PipelineContext, RegisteredQueryAccessor } from "./sdk.types";

export async function runGateStep<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  queryAcc: RegisteredQueryAccessor,
  codec: CodecInstance<EntityRecord>,
  crypto: CryptoProvider,
  readScope: string,
  readFilters: JsonObject,
  targetKey: string,
  input: TransportInvocationInput,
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
          const snap = await queryAcc.fetch(readFilters, [targetKey]);
          return isNotModified(snap) ? { entities: [], cas: "" } : snap;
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
    if (err instanceof GateError) return failResult(err.code, err.message, input.traceId, err.retryable);
    throw err;
  }
}

function divergenceConflict<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  codec: CodecInstance<EntityRecord>,
  scope: string,
  expectedCas: string,
  actualCas: string,
  entities: readonly EntityRecord[],
  input: TransportInvocationInput,
): TransportInvocationResult {
  const div = codec.frame({
    scope,
    prev: null,
    curr: { state: codec.hashState(ctx.config.version, entities), cas: actualCas, entities },
    view: { format: input.sync.format },
  });
  return conflictResult("CAS_CONFLICT", input.traceId, undefined, div, expectedCas, actualCas);
}

export async function checkRacyCasPrecondition<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  queryAcc: RegisteredQueryAccessor,
  codec: CodecInstance<EntityRecord>,
  crypto: CryptoProvider,
  ifTok: ParsedToken,
  scope: string,
  filters: JsonObject,
  prevEntry: BaselineEntry | null,
  targetKey: string,
  hasNativeCas: boolean | undefined,
  input: TransportInvocationInput,
): Promise<TransportInvocationResult | null> {
  if (hasNativeCas !== false) return null;
  if (!input.sync.allowRacyCas) {
    return conflictResult("RACY_CAS_REQUIRED", input.traceId, "Backend lacks native CAS; pass --allow-racy-cas", undefined, ifTok.cas);
  }
  const live = await queryAcc.fetch(filters, [targetKey]);
  if (isNotModified(live)) return null;
  if (live.cas !== ifTok.cas) return divergenceConflict(ctx, codec, scope, ifTok.cas, live.cas, live.entities, input);
  if (prevEntry === null) return null;
  const prevTarget = prevEntry.entities.find((e) => e[queryAcc.policy.keyField] === targetKey);
  const liveTarget = live.entities.find((e) => e[queryAcc.policy.keyField] === targetKey);
  if (prevTarget === undefined || liveTarget === undefined) {
    return divergenceConflict(ctx, codec, scope, ifTok.cas, live.cas, live.entities, input);
  }
  const prevCasView = projectCas(queryAcc.policy, prevTarget, crypto, true);
  const liveCasView = projectCas(queryAcc.policy, liveTarget, crypto, false);
  if (!jsonValuesEqual(prevCasView, liveCasView)) {
    return divergenceConflict(ctx, codec, scope, ifTok.cas, live.cas, live.entities, input);
  }
  return null;
}

export async function checkVisibilityAndCas<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  queryAcc: RegisteredQueryAccessor,
  codec: CodecInstance<EntityRecord>,
  ifTok: ParsedToken,
  scope: string,
  filters: JsonObject,
  prevEntry: BaselineEntry | null,
  targetKey: string,
  requiredFields: readonly string[],
  meta: ScopeMetadata | null,
  input: TransportInvocationInput,
): Promise<TransportInvocationResult | null> {
  if (ifTok.viewSig === null) return null;
  const registry = createFieldsRegistry(meta?.known_fields);
  try {
    let inWindow: boolean | undefined;
    if (queryAcc.hooks.assertVisibility !== undefined) {
      inWindow = await queryAcc.hooks.assertVisibility(scope, ifTok.viewSig, [targetKey]);
    } else if (prevEntry !== null) {
      const status = codec.checkWindow({
        entities: prevEntry.entities,
        viewSig: ifTok.viewSig,
        priority: queryAcc.priority,
        targetKey,
        alreadyProjected: true,
      });
      if (status === "missing_bound") throw new ViewSigError("HIDDEN_TARGET", `Window bound missing for ${targetKey}`);
      inWindow = status === "in";
    } else if (ifTok.viewSig.afterKey !== undefined || ifTok.viewSig.cutKey !== undefined) {
      const keys = [targetKey, ifTok.viewSig.afterKey, ifTok.viewSig.cutKey].filter((k): k is string => k !== undefined);
      const live = await queryAcc.fetch(filters, keys);
      if (!isNotModified(live)) {
        if (live.cas !== ifTok.cas) return divergenceConflict(ctx, codec, scope, ifTok.cas, live.cas, live.entities, input);
        const status = codec.checkWindow({
          entities: live.entities,
          viewSig: ifTok.viewSig,
          priority: queryAcc.priority,
          targetKey,
        });
        if (status === "missing_bound") return divergenceConflict(ctx, codec, scope, ifTok.cas, live.cas, live.entities, input);
        inWindow = status === "in";
      }
    }
    assertVisible(queryAcc.policy, ifTok.viewSig, { targetKey, requiredFields, fieldsRegistry: registry, inWindow });
    return null;
  } catch (err) {
    if (err instanceof ViewSigError) return conflictResult(err.code, input.traceId, err.message);
    throw err;
  }
}

export async function runPlanMode<TEntity extends EntityRecord, TArgs extends EntityRecord>(
  def: MutateHandlerDef<TEntity, TArgs>,
  args: TArgs,
  queryAcc: RegisteredQueryAccessor,
  codec: CodecInstance<EntityRecord>,
  ifTok: ParsedToken | null,
  prevEntry: BaselineEntry | null,
  readFilters: JsonObject,
  targetKey: string,
  format: TransportInvocationInput["sync"]["format"],
): Promise<TransportInvocationResult> {
  const live = await queryAcc.fetch(readFilters, [targetKey]);
  let currEntities: readonly EntityRecord[];
  let liveCas: string | null;
  if (isNotModified(live)) {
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
  const nextEntities = def.plan !== undefined ? await def.plan({ args, curr: currEntities }) : currEntities;
  const planFrame = codec.framePlan({ precond, cas: liveCas, curr: currEntities, next: nextEntities, view: { format } });
  return { outcome: "OK", exitCode: 0, frame: planFrame, renderEntities: planFrame.renderEntities };
}

export async function resolveMutateRequest<TEntity extends EntityRecord, TArgs extends EntityRecord>(
  def: MutateHandlerDef<TEntity, TArgs>,
  queryRegistry: ReadonlyMap<string, RegisteredQueryAccessor>,
  input: TransportInvocationInput,
): Promise<MutateStep<{ readonly args: TArgs; readonly queryAcc: RegisteredQueryAccessor }>> {
  const parsedArgs = await validateWithSchema(def.args, input.args);
  if (parsedArgs.issues !== undefined) {
    return { error: failResult("INVALID_ARGS", parsedArgs.issues[0]?.message ?? "Invalid mutation args", input.traceId) };
  }
  if (!input.sync.plan && (def.requireOpId ?? false) && (input.sync.opId === undefined || input.sync.opId.length === 0)) {
    return { error: failResult("MISSING_OP_ID", `Command "${input.command}" requires --op-id`, input.traceId) };
  }
  const queryAcc = queryRegistry.get(def.readScope);
  if (queryAcc === undefined) {
    return { error: failResult("INVALID_POLICY", `Unknown readScope "${def.readScope}"`, input.traceId) };
  }
  return { value: { args: parsedArgs.value, queryAcc } };
}

export function resolveIfToken(input: TransportInvocationInput): MutateStep<ParsedToken | null> {
  if (input.sync.ifState === undefined) return { value: null };
  try {
    return { value: parseToken(input.sync.ifState) };
  } catch (err) {
    const code = err instanceof ViewSigError ? err.code : "INVALID_TOKEN";
    return { error: failResult(code, "Invalid --if-state token", input.traceId) };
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
  defaultReadScope: string,
  resolveScopeMeta: (s: string) => Promise<ScopeMetadata | null>,
  fetchBaseline?: ((ver: ProtocolVersion, scope: string, stateDigest: string) => Promise<readonly EntityRecord[] | null>) | undefined,
): Promise<{ readonly resolvedScope: string; readonly meta: ScopeMetadata | null; readonly prevEntry: BaselineEntry | null }> {
  const lookupScope = ifTok.scope ?? defaultReadScope;
  const meta = await resolveScopeMeta(lookupScope);
  const resolvedScope = meta?.scope ?? (ifTok.scope === null ? defaultReadScope : lookupScope);
  if (fetchBaseline !== undefined) {
    const entities = await fetchBaseline(ctx.config.version, resolvedScope, ifTok.state);
    return {
      resolvedScope,
      meta,
      prevEntry:
        entities !== null
          ? { protocolVer: ctx.config.version, scope: resolvedScope, stateDigest: ifTok.state, cas: ifTok.cas, entities }
          : null,
    };
  }
  const store = ctx.config.store;
  const prevEntry = store !== undefined ? await store.baselines.getBaseline(ctx.config.version, resolvedScope, ifTok.state) : null;
  return { resolvedScope, meta, prevEntry };
}

export async function verifyBareTokenState(
  ifTok: ParsedToken,
  prevEntry: BaselineEntry | null,
  input: TransportInvocationInput,
): Promise<TransportInvocationResult | null> {
  if (ifTok.scope !== null || prevEntry !== null) return null;
  return conflictResult("SCOPE_MISMATCH", input.traceId, "Bare token state not present under the resolved scope (cache miss)");
}
