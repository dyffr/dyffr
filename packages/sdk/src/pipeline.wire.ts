import { type CodecInstance, computeScope, createCodec } from "@dyffr/codec";
import { type EntityRecord, type JsonObject, type ScopeMetadata, isJsonObject } from "@dyffr/contracts";
import { executeCommittedMutate } from "./mutate-execute.core";
import { runMutatePreconditionGuards } from "./mutate-guards.core";
import { loadIfBaseline, resolveIfToken, resolveMutateRequest, runPlanMode } from "./mutate-pipeline.core";
import { authzDigest, failResult, resolvePipelineCrypto, resolveScopeMetaFor, validateAxisCapabilities } from "./query-pipeline.core";
import type { MutatePipelineFn } from "./sdk.types";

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

export const executeMutatePipeline: MutatePipelineFn = (ctx, def, queryRegistry, input, caps, onProgress) =>
  runMutatePipeline(ctx, def, queryRegistry, input, caps, onProgress);
