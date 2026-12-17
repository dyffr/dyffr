import {
  CodecError,
  type CodecInstance,
  type FrameResult,
  type ViewOptions,
  computeScope,
  createCodec,
  validateWithSchema,
} from "@dyffr/codec";
import {
  type EntityRecord,
  type JsonObject,
  type ScopeMetadata,
  type TransportCapabilities,
  type TransportInvocationInput,
  type TransportInvocationResult,
  isJsonObject,
  matchesDigestPrefix,
} from "@dyffr/contracts";
import { createFieldsRegistry, formatViewSig, parseToken } from "@dyffr/viewsig";
import { executeCommittedMutate } from "./mutate-execute.core";
import { runMutatePreconditionGuards } from "./mutate-guards.core";
import { loadIfBaseline, resolveIfToken, resolveMutateRequest, runPlanMode } from "./mutate-pipeline.core";
import {
  authzDigest,
  buildPrevInput,
  createQueryCodec,
  decodeAfterCursor,
  failResult,
  ifNoneMatchCasFor,
  isNotModified,
  loadPrevEntry,
  normalizeCanonicalJson,
  parseHaveToken,
  parseSinceToken,
  resolvePipelineCrypto,
  resolveRepairFrameEntities,
  resolveScopeMetaFor,
  tryFastUnchangedEligible,
  validateAxisCapabilities,
} from "./query-pipeline.core";
import { handleNotModifiedQuery, persistQueryMetaAndBaseline, shouldForceSnapshot } from "./query-steps.core";
import type { MutatePipelineFn, PipelineContext, QueryHandlerDef, QueryPipelineFn } from "./sdk.types";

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
  const have = parseHaveToken(input);
  if (have.error !== undefined) return have.error;
  const sinceTok = since.value;
  const sameScope = sinceTok !== null && (sinceTok.scope === null || matchesDigestPrefix(sinceTok.scope, scope));
  const meta = await resolveScopeMetaFor(def, ctx.config.store, ver, scope);
  const registry = createFieldsRegistry(meta?.known_fields);
  const prevEntry = await loadPrevEntry(ctx, def, ver, scope, sinceTok, sameScope);
  const view: ViewOptions<TEntity> = {
    fields: input.sync.fields,
    budget: input.sync.budget,
    after: decodeAfterCursor(input.sync.after),
    format: input.sync.format,
    repairPrefix: input.sync.repair,
    priority: def.priority,
    fieldsRegistry: registry,
  };
  const forceSnapshot = shouldForceSnapshot(ctx, codec, prevEntry, sinceTok, sameScope, have.value, registry, def.priority);
  const canFast = tryFastUnchangedEligible(codec, scope, sinceTok, sameScope, input, view);
  const fetched = await def.fetch({
    filters: parsedArgs.value,
    ifNoneMatchCas: forceSnapshot ? undefined : ifNoneMatchCasFor(sinceTok, sameScope, canFast, prevEntry),
  });
  if (isNotModified(fetched)) {
    return handleNotModifiedQuery(ctx, codec, scope, sinceTok, prevEntry, canFast, view, input.traceId, have.value, registry);
  }
  let currState: string;
  try {
    currState = codec.hashState(ver, fetched.entities);
  } catch (err) {
    if (err instanceof CodecError && err.code === "INVALID_CBOR") return failResult("INVALID_CBOR", err.message, input.traceId);
    throw err;
  }
  if (
    canFast &&
    sinceTok !== null &&
    sameScope &&
    prevEntry !== null &&
    !forceSnapshot &&
    fetched.cas === sinceTok.cas &&
    matchesDigestPrefix(sinceTok.state, currState)
  ) {
    return handleNotModifiedQuery(ctx, codec, scope, sinceTok, prevEntry, canFast, view, input.traceId, have.value, registry);
  }
  if (canFast && sinceTok !== null) {
    const fast = codec.tryFrameUnchanged({
      scope,
      since: sinceTok,
      currState,
      currCas: fetched.cas,
      view,
      hasAttestation: have.value !== null,
    });
    if (fast !== null) return { outcome: "OK", exitCode: 0, frame: fast, renderEntities: fast.renderEntities };
  }
  const frameEntities = resolveRepairFrameEntities(
    ver,
    ctx.policy,
    fetched.entities,
    crypto,
    ctx.config.codec?.hasher,
    input.sync.repair,
    caps.merkle,
  );
  let framed: FrameResult;
  try {
    framed = codec.frame({
      scope,
      prev: buildPrevInput(prevEntry, sinceTok),
      curr: { state: currState, cas: fetched.cas, entities: frameEntities, upstreamTruncated: fetched.upstreamTruncated },
      view,
      forceSnapshot,
      hasAttestation: have.value !== null,
    });
  } catch (err) {
    if (err instanceof CodecError && err.code === "INVALID_CBOR") {
      return failResult("INVALID_CBOR", err.message, input.traceId);
    }
    throw err;
  }
  const issuedViewSig = framed.token !== null ? parseToken(framed.token).viewSig : null;
  const viewSigStr = issuedViewSig !== null ? formatViewSig(issuedViewSig) : "";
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
    skipBaseline: input.sync.repair !== undefined,
    viewSigStr,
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
  let defaultFiltersValid = true;
  try {
    defaultFilters = await queryAcc.parseFilters({});
  } catch {
    defaultFiltersValid = false;
  }
  const tok = resolveIfToken(input);
  if (tok.error !== undefined) return tok.error;
  const ifTok = tok.value;
  if (!defaultFiltersValid && (ifTok === null || ifTok.scope === null)) {
    return failResult("INVALID_ARGS", `readScope "${def.readScope}" requires filters`, input.traceId);
  }
  const readScope = computeScope(ver, def.readScope, defaultFilters, authz, codec.schemaHash, ctx.config.codec?.hasher);
  const targetKey = def.targetKey(args);
  const resolveScopeMeta = (s: string): Promise<ScopeMetadata | null> => resolveScopeMetaFor(queryAcc.hooks, ctx.config.store, ver, s);
  const baseline =
    ifTok !== null
      ? await loadIfBaseline(ctx, ifTok, readScope, resolveScopeMeta, queryAcc.hooks.fetchBaseline)
      : { resolvedScope: readScope, meta: null, prevEntry: null };
  const readFilters =
    baseline.meta !== null && isJsonObject(baseline.meta.canonical_filters) ? baseline.meta.canonical_filters : defaultFilters;
  const guardErr = await runMutatePreconditionGuards(
    ctx,
    def,
    args,
    queryAcc,
    codec,
    crypto,
    ifTok,
    baseline,
    readScope,
    readFilters,
    targetKey,
    input,
    authzDigest(authz),
    resolveScopeMeta,
    onProgress,
  );
  if (guardErr !== null) return guardErr;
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
    meta: baseline.meta,
    input,
    caps,
  });
};

export const executeQueryPipeline: QueryPipelineFn = (ctx, def, input, caps) => runQueryPipeline(ctx, def, input, caps);

export const executeMutatePipeline: MutatePipelineFn = (ctx, def, queryRegistry, input, caps, onProgress) =>
  runMutatePipeline(ctx, def, queryRegistry, input, caps, onProgress);
