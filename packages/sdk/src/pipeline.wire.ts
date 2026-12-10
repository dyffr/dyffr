import { type CodecInstance, type ViewOptions, computeScope, createCodec, projectSync, validateWithSchema } from "@dyffr/codec";
import {
  type BaselineEntry,
  type EntityRecord,
  type JsonObject,
  type ParsedToken,
  type ScopeMetadata,
  type TransportCapabilities,
  type TransportInvocationInput,
  type TransportInvocationResult,
  isJsonObject,
  matchesDigestPrefix,
} from "@dyffr/contracts";
import { buildMerkleTrie, extractRepairSubtree } from "@dyffr/merkle";
import { createFieldsRegistry } from "@dyffr/viewsig";
import { executeCommittedMutate } from "./mutate-execute.core";
import {
  assertTokenScope,
  checkRacyCasPrecondition,
  checkVisibilityAndCas,
  loadIfBaseline,
  resolveIfToken,
  resolveMutateRequest,
  runGateStep,
  runPlanMode,
} from "./mutate-pipeline.core";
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
  resolveScopeMetaFor,
  tryFastUnchangedEligible,
  validateAxisCapabilities,
} from "./query-pipeline.core";
import { handleNotModifiedQuery, persistQueryMetaAndBaseline, shouldForceSnapshot } from "./query-steps.core";
import type {
  MutateHandlerDef,
  MutatePipelineFn,
  PipelineContext,
  QueryHandlerDef,
  QueryPipelineFn,
  RegisteredQueryAccessor,
} from "./sdk.types";

async function assertTokenVisibility<TEntity extends EntityRecord, TArgs extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: MutateHandlerDef<TEntity, TArgs>,
  args: TArgs,
  queryAcc: RegisteredQueryAccessor,
  codec: CodecInstance<EntityRecord>,
  ifTok: ParsedToken,
  scope: string,
  readScope: string,
  readFilters: JsonObject,
  prevEntry: BaselineEntry | null,
  meta: ScopeMetadata | null,
  input: TransportInvocationInput,
  authzId: string,
  resolveScopeMeta: (s: string) => Promise<ScopeMetadata | null>,
): Promise<TransportInvocationResult | null> {
  const scopeErr = await assertTokenScope(
    ifTok,
    readScope,
    normalizeCanonicalJson(def.writeScope(args)),
    authzId,
    codec.schemaHash,
    resolveScopeMeta,
    input.traceId,
  );
  if (scopeErr !== null) return scopeErr;
  return checkVisibilityAndCas(
    ctx,
    queryAcc,
    codec,
    ifTok,
    scope,
    readFilters,
    prevEntry,
    def.targetKey(args),
    def.requiredFields?.(args) ?? [],
    meta,
    input,
  );
}

async function runQueryPipeline<TEntity extends EntityRecord, TFilters extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: QueryHandlerDef<TEntity, TFilters>,
  input: TransportInvocationInput,
  caps: TransportCapabilities,
): Promise<TransportInvocationResult> {
  const capErr = validateAxisCapabilities(caps, "query", input);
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
  const meta = await resolveScopeMetaFor(def, ctx.config.store, ver, scope);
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
  if (isNotModified(fetched)) return handleNotModifiedQuery(ctx, codec, scope, sinceTok, prevEntry, canFast, view, input.traceId);
  const currState = codec.hashState(ver, fetched.entities);
  if (canFast && sinceTok !== null) {
    const fast = codec.tryFrameUnchanged({ scope, since: sinceTok, currState, currCas: fetched.cas, view });
    if (fast !== null) return { outcome: "OK", exitCode: 0, frame: fast, renderEntities: fast.renderEntities };
  }
  let repairCount = 0;
  if (caps.merkle && input.sync.repair !== undefined) {
    const trie = buildMerkleTrie(
      ver,
      fetched.entities.map((e) => projectSync(ctx.policy, e, crypto)),
      ctx.policy.keyField,
      ctx.config.codec?.hasher,
    );
    repairCount = extractRepairSubtree(trie, input.sync.repair, ctx.config.codec?.hasher).attestation.count;
  }
  const forceSnapshot = shouldForceSnapshot(ctx, codec, prevEntry, sinceTok, sameScope, input, registry, def.priority);
  const framed = codec.frame({
    scope,
    prev: buildPrevInput(prevEntry, sinceTok),
    curr: { state: currState, cas: fetched.cas, entities: fetched.entities, upstreamTruncated: fetched.upstreamTruncated },
    view,
    forceSnapshot,
    hasAttestation: input.sync.have !== undefined || repairCount > 0,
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

const runMutatePipeline: MutatePipelineFn = async (ctx, def, queryRegistry, input, caps, onProgress) => {
  const capErr = validateAxisCapabilities(caps, "mutate", input);
  if (capErr !== null) return capErr;
  const req = await resolveMutateRequest(def, queryRegistry, input);
  if (req.error !== undefined) return req.error;
  const { args, queryAcc } = req.value;
  const ver = ctx.config.version;
  const crypto = resolvePipelineCrypto(ctx);
  const codec: CodecInstance<EntityRecord> = createCodec<EntityRecord>(queryAcc.policy, { ...ctx.config.codec, crypto, protocolVer: ver });
  const authz = await ctx.authz({ headers: input.headers ?? {}, authHeader: input.authHeader, traceId: input.traceId });
  let defaultFilters: JsonObject = {};
  try {
    defaultFilters = await queryAcc.parseFilters({});
  } catch {
    if (input.sync.ifState === undefined) return failResult("INVALID_ARGS", `readScope "${def.readScope}" requires filters`, input.traceId);
  }
  const readScope = computeScope(ver, def.readScope, defaultFilters, authz, codec.schemaHash, ctx.config.codec?.hasher);
  const targetKey = def.targetKey(args);
  const gateErr = await runGateStep(ctx, queryAcc, codec, crypto, readScope, defaultFilters, targetKey, input, onProgress);
  if (gateErr !== null) return gateErr;
  const tok = resolveIfToken(input);
  if (tok.error !== undefined) return tok.error;
  const ifTok = tok.value;
  const resolveScopeMeta = (s: string): Promise<ScopeMetadata | null> => resolveScopeMetaFor(queryAcc.hooks, ctx.config.store, ver, s);
  const baseline =
    ifTok !== null
      ? await loadIfBaseline(ctx, ifTok, readScope, resolveScopeMeta)
      : { resolvedScope: readScope, meta: null, prevEntry: null };
  const readFilters =
    baseline.meta !== null && isJsonObject(baseline.meta.canonical_filters) ? baseline.meta.canonical_filters : defaultFilters;
  if (ifTok !== null) {
    const tokErr = await assertTokenVisibility(
      ctx,
      def,
      args,
      queryAcc,
      codec,
      ifTok,
      baseline.resolvedScope,
      readScope,
      readFilters,
      baseline.prevEntry,
      baseline.meta,
      input,
      authzDigest(authz),
      resolveScopeMeta,
    );
    if (tokErr !== null) return tokErr;
    const racyErr = await checkRacyCasPrecondition(
      ctx,
      queryAcc,
      codec,
      crypto,
      ifTok,
      baseline.resolvedScope,
      readFilters,
      baseline.prevEntry,
      targetKey,
      def.hasNativeCas,
      input,
    );
    if (racyErr !== null) return racyErr;
  }
  if (input.sync.plan) {
    return runPlanMode(def, args, queryAcc, codec, ifTok, baseline.prevEntry, readFilters, targetKey, input.sync.format);
  }
  return executeCommittedMutate({
    ctx,
    def,
    queryAcc,
    codec,
    crypto,
    args,
    scope: baseline.resolvedScope,
    readFilters,
    ifTok,
    prevEntry: baseline.prevEntry,
    input,
    caps,
  });
};

export const executeQueryPipeline: QueryPipelineFn = (ctx, def, input, caps) => runQueryPipeline(ctx, def, input, caps);

export const executeMutatePipeline: MutatePipelineFn = (ctx, def, queryRegistry, input, caps, onProgress) =>
  runMutatePipeline(ctx, def, queryRegistry, input, caps, onProgress);
