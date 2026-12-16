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
import { assertScopeCompatible, assertVisible, createFieldsRegistry, formatViewSig, parseToken } from "@dyffr/viewsig";
import { conflictResult } from "./mutate.types";
import { failResult, isNotModified, resolveGateAnchorStore, resolveViewOptionsFromToken } from "./query-pipeline.core";
import { persistQueryMetaAndBaseline } from "./query-steps.core";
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
  ifTok: ParsedToken | null = null,
  meta: ScopeMetadata | null = null,
  authzId = "",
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
    const fullSnap = await queryAcc.fetch(readFilters);
    const entities = isNotModified(fullSnap) ? gateRes.entities : fullSnap.entities;
    const cas = isNotModified(fullSnap) || fullSnap.cas.length === 0 ? gateRes.cas : fullSnap.cas;
    const state = codec.hashState(ctx.config.version, entities);
    const view = resolveViewOptionsFromToken(queryAcc.policy, ifTok, meta, input.sync, queryAcc.priority);
    const frame = codec.frame({
      scope: readScope,
      prev: null,
      curr: { state, cas, entities },
      view,
    });
    if (cas.length > 0) {
      const parsedSig = frame.token !== null ? parseToken(frame.token).viewSig : null;
      const anchorCtx: typeof ctx = {
        ...ctx,
        policy: queryAcc.policy,
        config: { ...ctx.config, store: resolveGateAnchorStore(ctx) },
      };
      await persistQueryMetaAndBaseline({
        ctx: anchorCtx,
        scope: readScope,
        command: meta?.command ?? "",
        filters: meta?.canonical_filters ?? readFilters,
        authzId: meta?.authz_identity ?? authzId,
        schemaHash: meta?.schema_hash ?? codec.schemaHash,
        currState: state,
        cas,
        entities,
        crypto,
        meta,
        fieldsEntry: frame.fieldsEntry,
        viewSigStr: parsedSig !== null ? formatViewSig(parsedSig) : "",
      });
    }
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
  ifTok: ParsedToken | null = null,
  prevEntry: BaselineEntry | null = null,
  meta: ScopeMetadata | null = null,
  priority: RegisteredQueryAccessor["priority"] = undefined,
): TransportInvocationResult {
  const prev =
    prevEntry !== null && ifTok !== null
      ? { state: prevEntry.stateDigest, cas: prevEntry.cas, entities: prevEntry.entities, viewSig: ifTok.viewSig, alreadyProjected: true }
      : null;
  const div = codec.frame({
    scope,
    prev,
    curr: { state: codec.hashState(ctx.config.version, entities), cas: actualCas, entities },
    view: resolveViewOptionsFromToken(codec.policy, ifTok, meta, input.sync, priority),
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
  if (live.cas !== ifTok.cas)
    return divergenceConflict(ctx, codec, scope, ifTok.cas, live.cas, live.entities, input, ifTok, prevEntry, null, queryAcc.priority);
  if (prevEntry === null) return null;
  const prevTarget = prevEntry.entities.find((e) => e[queryAcc.policy.keyField] === targetKey);
  const liveTarget = live.entities.find((e) => e[queryAcc.policy.keyField] === targetKey);
  if (prevTarget === undefined || liveTarget === undefined) {
    return divergenceConflict(ctx, codec, scope, ifTok.cas, live.cas, live.entities, input, ifTok, prevEntry, null, queryAcc.priority);
  }
  const prevCasView = projectCas(queryAcc.policy, prevTarget, crypto, true);
  const liveCasView = projectCas(queryAcc.policy, liveTarget, crypto, false);
  if (!jsonValuesEqual(prevCasView, liveCasView)) {
    return divergenceConflict(ctx, codec, scope, ifTok.cas, live.cas, live.entities, input, ifTok, prevEntry, null, queryAcc.priority);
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
      if (input.sync.opId === undefined && ifTok.scope !== null) {
        const live = await queryAcc.fetch(filters);
        if (!isNotModified(live) && live.cas !== ifTok.cas) {
          return divergenceConflict(
            ctx,
            codec,
            scope,
            ifTok.cas,
            live.cas,
            live.entities,
            input,
            ifTok,
            prevEntry,
            meta,
            queryAcc.priority,
          );
        }
      }
      const status = codec.checkWindow({
        entities: prevEntry.entities,
        viewSig: ifTok.viewSig,
        priority: queryAcc.priority,
        targetKey,
        alreadyProjected: true,
      });
      if (status === "missing_bound") throw new ViewSigError("HIDDEN_TARGET", `Window bound missing for ${targetKey}`);
      inWindow = status === "in";
      if (!inWindow) return conflictResult("HIDDEN_TARGET", input.traceId, `Window bound excludes target ${targetKey}`);
    } else if (ifTok.viewSig.afterKey !== undefined || ifTok.viewSig.cutKey !== undefined) {
      const keys = [targetKey, ifTok.viewSig.afterKey, ifTok.viewSig.cutKey].filter((k): k is string => k !== undefined);
      const live = await queryAcc.fetch(filters, keys);
      if (!isNotModified(live)) {
        if (live.cas !== ifTok.cas)
          return divergenceConflict(
            ctx,
            codec,
            scope,
            ifTok.cas,
            live.cas,
            live.entities,
            input,
            ifTok,
            prevEntry,
            meta,
            queryAcc.priority,
          );
        const status = codec.checkWindow({
          entities: live.entities,
          viewSig: ifTok.viewSig,
          priority: queryAcc.priority,
          targetKey,
        });
        if (status === "missing_bound")
          return divergenceConflict(
            ctx,
            codec,
            scope,
            ifTok.cas,
            live.cas,
            live.entities,
            input,
            ifTok,
            prevEntry,
            meta,
            queryAcc.priority,
          );
        inWindow = status === "in";
        if (!inWindow) return conflictResult("HIDDEN_TARGET", input.traceId, `Window bound excludes target ${targetKey}`);
      }
    }
    assertVisible(queryAcc.policy, ifTok.viewSig, { targetKey, requiredFields, fieldsRegistry: registry, inWindow });
    return null;
  } catch (err) {
    if (err instanceof ViewSigError) {
      if (
        err.code === "UNKNOWN_FIELDS_DIGEST" &&
        requiredFields.length === 0 &&
        ifTok.viewSig.cutKey === undefined &&
        ifTok.viewSig.afterKey === undefined
      ) {
        return null;
      }
      return conflictResult(err.code, input.traceId, err.message);
    }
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
  let nextEntities = currEntities;
  if (def.plan !== undefined) {
    nextEntities = await def.plan({ args, curr: currEntities });
  } else {
    const writePatch = def.writeScope(args);
    const keyField = queryAcc.policy.keyField;
    nextEntities = currEntities.map((entity) => {
      if (entity[keyField] !== targetKey) return entity;
      const patch: Record<string, EntityRecord[string]> = {};
      for (const [k, v] of Object.entries(writePatch)) {
        if (v !== undefined) patch[k] = v;
      }
      for (const [k, v] of Object.entries(args)) {
        if (k !== keyField && v !== undefined && Object.hasOwn(entity, k) && !Object.hasOwn(patch, k)) {
          patch[k] = v;
        }
      }
      return { ...entity, ...patch };
    });
  }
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
  const args: TArgs = { ...input.args, ...parsedArgs.value };
  return { value: { args, queryAcc } };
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
