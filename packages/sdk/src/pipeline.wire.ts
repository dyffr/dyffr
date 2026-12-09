import { type CodecInstance, type ViewOptions, computeScope, createCodec, validateWithSchema } from "@dyffr/codec";
import type {
  BaselineEntry,
  EntityRecord,
  ParsedToken,
  ScopeMetadata,
  TransportCapabilities,
  TransportInvocationInput,
  TransportInvocationResult,
  TransportProgressEvent,
} from "@dyffr/contracts";
import { createFieldsRegistry, matchesDigestPrefix } from "@dyffr/viewsig";
import { executeCommittedMutate } from "./mutate-execute.core";
import {
  assertTokenScope,
  checkVisibilityAndCas,
  loadIfBaseline,
  resolveIfToken,
  resolveMutateRequest,
  runGateStep,
  runPlanMode,
} from "./mutate-pipeline.core";
import { type PipelineDeps, executeMutatePipelineCore, executeQueryPipelineCore } from "./pipeline.core";
import {
  authzDigest,
  buildPrevInput,
  createQueryCodec,
  failResult,
  ifNoneMatchCasFor,
  isNotModified,
  loadPrevEntry,
  normalizeCanonicalJson,
  parseSinceToken,
  resolvePipelineCrypto,
  resolveQueryScopeMeta,
  tryFastUnchangedEligible,
  validateAxisCapabilities,
} from "./query-pipeline.core";
import { handleNotModifiedQuery, persistQueryMetaAndBaseline, shouldForceSnapshot } from "./query-steps.core";
import type {
  MutateHandlerDef,
  MutateHelpers,
  MutatePipelineFn,
  PipelineContext,
  QueryHandlerDef,
  QueryPipelineFn,
  RegisteredQueryAccessor,
} from "./sdk.types";

const MUTATE_HELPERS: MutateHelpers = {
  validateCaps: validateAxisCapabilities,
  failResult,
  resolveCrypto: resolvePipelineCrypto,
  normalizeJson: normalizeCanonicalJson,
  authzDigest,
};

async function assertTokenVisibility<TEntity extends EntityRecord, TArgs extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: MutateHandlerDef<TEntity, TArgs>,
  args: TArgs,
  queryAcc: RegisteredQueryAccessor,
  codec: CodecInstance<EntityRecord>,
  ifTok: ParsedToken,
  scope: string,
  readScope: string,
  prevEntry: BaselineEntry | null,
  meta: ScopeMetadata | null,
  input: TransportInvocationInput,
  authzId: string,
  helpers: MutateHelpers,
  resolveScopeMeta: (s: string) => Promise<ScopeMetadata | null>,
): Promise<TransportInvocationResult | null> {
  const scopeErr = await assertTokenScope(
    ifTok,
    readScope,
    helpers.normalizeJson(def.writeScope(args)),
    authzId,
    codec.schemaHash,
    resolveScopeMeta,
    input.traceId,
  );
  if (scopeErr !== null) return scopeErr;
  const visErr = await checkVisibilityAndCas(
    ctx,
    queryAcc,
    codec,
    ifTok,
    scope,
    prevEntry,
    def.targetKey(args),
    def.requiredFields?.(args) ?? [],
    meta,
    input,
  );
  if (visErr !== null) return visErr;
  return null;
}

async function runQueryPipeline<TEntity extends EntityRecord, TFilters extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: QueryHandlerDef<TEntity, TFilters>,
  input: TransportInvocationInput,
  caps: TransportCapabilities,
): Promise<TransportInvocationResult> {
  const capErr = validateAxisCapabilities(caps, input);
  if (capErr !== null) return capErr;
  const parsedArgs = await validateWithSchema(def.filters, input.args);
  if (parsedArgs.issues !== undefined) {
    return failResult("INVALID_ARGS", parsedArgs.issues[0]?.message ?? "Invalid query filters", input.traceId);
  }
  const crypto = resolvePipelineCrypto(ctx);
  const codec = createQueryCodec(ctx, crypto);
  const authz = await ctx.authz({ headers: input.headers ?? {}, authHeader: input.authHeader, traceId: input.traceId });
  const canonicalFilters = normalizeCanonicalJson(parsedArgs.value);
  const ver = ctx.config.version;
  const scope = computeScope(ver, input.command, canonicalFilters, authz, codec.schemaHash, ctx.config.codec?.hasher);
  const since = parseSinceToken(input);
  if (since.error !== undefined) return since.error;
  const sinceTok = since.value;
  const sameScope = sinceTok !== null && (sinceTok.scope === null || matchesDigestPrefix(sinceTok.scope, scope));
  const meta = await resolveQueryScopeMeta(ctx, def, ver, scope);
  const registry = createFieldsRegistry(meta?.known_fields);
  const prevEntry = await loadPrevEntry(ctx, def, ver, scope, sinceTok, sameScope);
  const canFast = tryFastUnchangedEligible(ctx, input, sinceTok, sameScope);
  const view: ViewOptions<TEntity> = {
    fields: input.sync.fields,
    budget: input.sync.budget,
    after: input.sync.after,
    format: input.sync.format,
    repairPrefix: input.sync.repair,
    priority: def.priority,
    fieldsRegistry: registry,
  };
  const fetched = await def.fetch({
    filters: parsedArgs.value,
    ifNoneMatchCas: ifNoneMatchCasFor(sinceTok, sameScope, canFast, prevEntry),
  });
  if (isNotModified(fetched)) return handleNotModifiedQuery(ctx, codec, crypto, scope, sinceTok, prevEntry, canFast, view, input.traceId);
  const currState = codec.hashState(ver, fetched.entities);
  if (canFast && sinceTok !== null) {
    const fast = codec.tryFrameUnchanged({ scope, since: sinceTok, currState, currCas: fetched.cas, view });
    if (fast !== null) return { outcome: "OK", exitCode: 0, frame: fast, renderEntities: fast.renderEntities };
  }
  const forceSnapshot = shouldForceSnapshot(ctx, codec, prevEntry, sinceTok, sameScope, input, registry, def.priority);
  const framed = codec.frame({
    scope,
    prev: buildPrevInput(prevEntry, sinceTok),
    curr: { state: currState, cas: fetched.cas, entities: fetched.entities, upstreamTruncated: fetched.upstreamTruncated },
    view,
    forceSnapshot,
  });
  await persistQueryMetaAndBaseline({
    ctx,
    scope,
    command: input.command,
    filters: canonicalFilters,
    authzId: authzDigest(authz),
    schemaHash: codec.schemaHash,
    currState,
    cas: fetched.cas,
    entities: fetched.entities,
    crypto,
    meta,
    fieldsEntry: framed.fieldsEntry,
  });
  return { outcome: "OK", exitCode: 0, frame: framed, renderEntities: framed.renderEntities };
}

async function runMutatePipeline<TEntity extends EntityRecord, TArgs extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: MutateHandlerDef<TEntity, TArgs>,
  queryRegistry: ReadonlyMap<string, RegisteredQueryAccessor>,
  input: TransportInvocationInput,
  caps: TransportCapabilities,
  helpers: MutateHelpers,
  onProgress?: (event: TransportProgressEvent) => void,
): Promise<TransportInvocationResult> {
  const capErr = helpers.validateCaps(caps, input);
  if (capErr !== null) return capErr;
  const req = await resolveMutateRequest(def, queryRegistry, input, helpers);
  if (req.error !== undefined) return req.error;
  const { args, queryAcc } = req.value;
  const ver = ctx.config.version;
  const crypto = helpers.resolveCrypto(ctx);
  const codec: CodecInstance<EntityRecord> = createCodec<EntityRecord>(queryAcc.policy, { ...ctx.config.codec, crypto, protocolVer: ver });
  const authz = await ctx.authz({ headers: input.headers ?? {}, authHeader: input.authHeader, traceId: input.traceId });
  const readScope = computeScope(ver, def.readScope, {}, authz, codec.schemaHash, ctx.config.codec?.hasher);
  const gateErr = await runGateStep(ctx, queryAcc, codec, crypto, readScope, input, helpers, onProgress);
  if (gateErr !== null) return gateErr;
  const tok = resolveIfToken(input, helpers);
  if (tok.error !== undefined) return tok.error;
  const ifTok = tok.value;
  const resolveScopeMeta = async (s: string): Promise<ScopeMetadata | null> => {
    if (queryAcc.hooks.resolveScopeMeta !== undefined) return queryAcc.hooks.resolveScopeMeta(s);
    return ctx.config.store ? ctx.config.store.baselines.getScopeMeta(ver, s) : null;
  };
  const scope = ifTok?.scope ?? readScope;
  const baseline = ifTok !== null ? await loadIfBaseline(ctx, ifTok, scope, resolveScopeMeta) : { meta: null, prevEntry: null };
  if (ifTok !== null) {
    const tokErr = await assertTokenVisibility(
      ctx,
      def,
      args,
      queryAcc,
      codec,
      ifTok,
      scope,
      readScope,
      baseline.prevEntry,
      baseline.meta,
      input,
      authzDigest(authz),
      helpers,
      resolveScopeMeta,
    );
    if (tokErr !== null) return tokErr;
  }
  if (input.sync.plan) return runPlanMode(queryAcc, codec, ifTok, baseline.prevEntry, def.targetKey(args), input.sync.format);
  return executeCommittedMutate({ ctx, def, queryAcc, codec, args, scope, ifTok, prevEntry: baseline.prevEntry, input, caps, helpers });
}

const PIPELINE_DEPS: PipelineDeps = {
  runQuery: runQueryPipeline,
  runMutate: (ctx, def, queryRegistry, input, caps, onProgress) =>
    runMutatePipeline(ctx, def, queryRegistry, input, caps, MUTATE_HELPERS, onProgress),
};

export const executeQueryPipeline: QueryPipelineFn = (ctx, def, input) => executeQueryPipelineCore(ctx, def, input, PIPELINE_DEPS);

export const executeMutatePipeline: MutatePipelineFn = (ctx, def, queryRegistry, input, onProgress) =>
  executeMutatePipelineCore(ctx, def, queryRegistry, input, PIPELINE_DEPS, onProgress);
