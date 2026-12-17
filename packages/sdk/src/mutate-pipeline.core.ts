import { type CodecInstance, validateWithSchema } from "@dyffr/codec";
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
} from "@dyffr/contracts";
import { assertScopeCompatible, assertVisible, createFieldsRegistry, parseToken } from "@dyffr/viewsig";
import {
  checkRacyCasPreconditionImpl,
  resolveCachedWindow,
  resolveColdWindow,
  runGateStepImpl,
  viewSigErrorResult,
} from "./mutate-window.core";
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
  ifTok: ParsedToken | null = null,
  meta: ScopeMetadata | null = null,
  authzId = "",
): Promise<TransportInvocationResult | null> {
  return runGateStepImpl({ ctx, queryAcc, codec, crypto, readScope, readFilters, targetKey, input, onProgress, ifTok, meta, authzId });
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
  return checkRacyCasPreconditionImpl({ ctx, queryAcc, codec, crypto, ifTok, scope, filters, prevEntry, targetKey, hasNativeCas, input });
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
      const step = await resolveCachedWindow(ctx, queryAcc, codec, ifTok, ifTok.viewSig, scope, filters, prevEntry, targetKey, meta, input);
      if (step.kind === "conflict") return step.result;
      inWindow = step.inWindow;
    } else if (ifTok.viewSig.afterKey !== undefined || ifTok.viewSig.cutKey !== undefined) {
      const step = await resolveColdWindow(ctx, queryAcc, codec, ifTok, ifTok.viewSig, scope, filters, targetKey, meta, input);
      if (step.kind === "conflict") return step.result;
      inWindow = step.inWindow;
    }
    assertVisible(queryAcc.policy, ifTok.viewSig, { targetKey, requiredFields, fieldsRegistry: registry, inWindow });
    return null;
  } catch (err) {
    if (err instanceof ViewSigError) return viewSigErrorResult(err, ifTok.viewSig, requiredFields, input);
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
  const precond = resolvePlanPrecond(ifTok, liveCas);
  let nextEntities = currEntities;
  if (def.plan !== undefined) {
    nextEntities = await def.plan({ args, curr: currEntities });
  } else {
    nextEntities = applyPlanPatch(def, args, queryAcc, currEntities, targetKey);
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

function resolvePlanPrecond(ifTok: ParsedToken | null, liveCas: string | null): PrecondStatus {
  if (ifTok === null) return "unverified";
  if (liveCas === ifTok.cas) return "ok";
  return "stale";
}

function applyPlanPatch<TEntity extends EntityRecord, TArgs extends EntityRecord>(
  def: MutateHandlerDef<TEntity, TArgs>,
  args: TArgs,
  queryAcc: RegisteredQueryAccessor,
  currEntities: readonly EntityRecord[],
  targetKey: string,
): readonly EntityRecord[] {
  const writePatch = def.writeScope(args);
  const keyField = queryAcc.policy.keyField;
  return currEntities.map((entity) => {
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
