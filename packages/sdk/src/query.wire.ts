import { type ViewOptions, computeScope, validateWithSchema } from "@dyffr/codec";
import {
  type EntityRecord,
  type FieldsLookup,
  type TransportCapabilities,
  type TransportInvocationInput,
  type TransportInvocationResult,
  matchesDigestPrefix,
} from "@dyffr/contracts";
import { createFieldsRegistry } from "@dyffr/viewsig";
import {
  type QueryPrepared,
  fetchQuerySnapshot,
  formatFrameViewSig,
  frameQuerySnapshot,
  hashQueryState,
  resolveFastPath,
} from "./query-frame.core";
import {
  authzDigest,
  createQueryCodec,
  decodeAfterCursor,
  failResult,
  loadPrevEntry,
  normalizeCanonicalJson,
  parseHaveToken,
  parseSinceToken,
  resolvePipelineCrypto,
  resolveScopeMetaFor,
  validateAxisCapabilities,
} from "./query-pipeline.core";
import { persistQueryMetaAndBaseline } from "./query-steps.core";
import type { MutateStep, PipelineContext, QueryHandlerDef, QueryPipelineFn } from "./sdk.types";

async function prepareQueryScope<TEntity extends EntityRecord, TFilters extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: QueryHandlerDef<TEntity, TFilters>,
  input: TransportInvocationInput,
  caps: TransportCapabilities,
): Promise<MutateStep<QueryPrepared<TEntity, TFilters>>> {
  const capErr = validateAxisCapabilities(caps, "query", input);
  if (capErr !== null) return { error: capErr };
  const parsedArgs = await validateWithSchema(def.filters, input.args);
  if (parsedArgs.issues !== undefined) {
    return { error: failResult("INVALID_ARGS", parsedArgs.issues[0]?.message ?? "Invalid query filters", input.traceId) };
  }
  const crypto = resolvePipelineCrypto(ctx);
  const codec = createQueryCodec(ctx, crypto);
  const authz = await ctx.authz({ headers: input.headers ?? {}, authHeader: input.authHeader, traceId: input.traceId });
  const canonicalFilters = normalizeCanonicalJson(parsedArgs.value);
  const ver = ctx.config.version;
  const scope = computeScope(ver, input.command, canonicalFilters, authz, codec.schemaHash, ctx.config.codec?.hasher);
  const since = parseSinceToken(input);
  if (since.error !== undefined) return { error: since.error };
  const have = parseHaveToken(input);
  if (have.error !== undefined) return { error: have.error };
  const sinceTok = since.value;
  const sameScope = sinceTok !== null && (sinceTok.scope === null || matchesDigestPrefix(sinceTok.scope, scope));
  const meta = await resolveScopeMetaFor(def, ctx.config.store, ver, scope);
  const registry = createFieldsRegistry(meta?.known_fields);
  const prevEntry = await loadPrevEntry(ctx, def, ver, scope, sinceTok, sameScope);
  return {
    value: {
      args: parsedArgs.value,
      ver,
      crypto,
      codec,
      authzId: authzDigest(authz),
      canonicalFilters,
      scope,
      sinceTok,
      sameScope,
      meta,
      registry,
      prevEntry,
      have: have.value,
    },
  };
}

function buildQueryView<TEntity extends EntityRecord, TFilters extends EntityRecord>(
  def: QueryHandlerDef<TEntity, TFilters>,
  input: TransportInvocationInput,
  registry: FieldsLookup,
): ViewOptions<TEntity> {
  return {
    fields: input.sync.fields,
    budget: input.sync.budget,
    after: decodeAfterCursor(input.sync.after),
    format: input.sync.format,
    repairPrefix: input.sync.repair,
    priority: def.priority,
    fieldsRegistry: registry,
  };
}

async function runQueryPipeline<TEntity extends EntityRecord, TFilters extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: QueryHandlerDef<TEntity, TFilters>,
  input: TransportInvocationInput,
  caps: TransportCapabilities,
): Promise<TransportInvocationResult> {
  const prepared = await prepareQueryScope(ctx, def, input, caps);
  if (prepared.error !== undefined) return prepared.error;
  const p = prepared.value;
  const view = buildQueryView(def, input, p.registry);
  const fetched = await fetchQuerySnapshot(ctx, def, p, input, view);
  if (fetched.kind === "not_modified") return fetched.result;
  const state = hashQueryState(p.codec, p.ver, fetched.snapshot.entities, input.traceId);
  if (state.kind === "error") return state.result;
  const fast = await resolveFastPath(ctx, p, input, view, state.state, fetched.snapshot, fetched.forceSnapshot, fetched.canFast);
  if (fast !== null) return fast;
  const framed = await frameQuerySnapshot(ctx, p, input, caps, view, state.state, fetched.snapshot, fetched.forceSnapshot);
  if (framed.kind === "error") return framed.result;
  await persistQueryMetaAndBaseline({
    ctx,
    scope: p.scope,
    command: input.command,
    filters: p.canonicalFilters,
    authzId: p.authzId,
    schemaHash: p.codec.schemaHash,
    currState: state.state,
    cas: fetched.snapshot.cas,
    entities: fetched.snapshot.entities,
    crypto: p.crypto,
    meta: p.meta,
    fieldsEntry: framed.frame.fieldsEntry,
    skipBaseline: input.sync.repair !== undefined,
    viewSigStr: formatFrameViewSig(framed.frame),
  });
  return { outcome: "OK", exitCode: 0, frame: framed.frame, renderEntities: framed.frame.renderEntities };
}

export const executeQueryPipeline: QueryPipelineFn = (ctx, def, input, caps) => runQueryPipeline(ctx, def, input, caps);
