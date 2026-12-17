import type { CodecInstance } from "@dyffr/codec";
import {
  type BaselineEntry,
  type CryptoProvider,
  type EntityRecord,
  type JsonObject,
  type ParsedToken,
  type ScopeMetadata,
  type TransportInvocationInput,
  type TransportInvocationResult,
  type TransportProgressEvent,
  findUniquePrefixHit,
} from "@dyffr/contracts";
import { formatViewSig } from "@dyffr/viewsig";
import {
  assertTokenScope,
  checkRacyCasPrecondition,
  checkVisibilityAndCas,
  runGateStep,
  verifyBareTokenState,
} from "./mutate-pipeline.core";
import { conflictResult } from "./mutate.types";
import { normalizeCanonicalJson } from "./query-pipeline.core";
import type { MutateHandlerDef, PipelineContext, RegisteredQueryAccessor } from "./sdk.types";

interface MutateBaseline {
  readonly resolvedScope: string;
  readonly meta: ScopeMetadata | null;
  readonly prevEntry: BaselineEntry | null;
}

function checkIssuedViews(
  storeOwnsViews: boolean,
  ifTok: ParsedToken,
  baseline: MutateBaseline,
  input: TransportInvocationInput,
): TransportInvocationResult | null {
  if (!storeOwnsViews || baseline.prevEntry === null) return null;
  const issued = baseline.meta?.issued_views ?? {};
  const stateHit = findUniquePrefixHit(Object.keys(issued), baseline.prevEntry.stateDigest);
  if (stateHit === "miss" || stateHit === "ambiguous") return null;
  const allowed = issued[stateHit] ?? [];
  const presented = ifTok.viewSig === null ? "" : formatViewSig(ifTok.viewSig);
  if (allowed.includes(presented)) return null;
  return conflictResult("INVALID_VIEWSIG", input.traceId, "Unissued or stripped ViewSig trailer");
}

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

export async function runMutatePreconditionGuards<TEntity extends EntityRecord, TArgs extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: MutateHandlerDef<TEntity, TArgs>,
  args: TArgs,
  queryAcc: RegisteredQueryAccessor,
  codec: CodecInstance<EntityRecord>,
  crypto: CryptoProvider,
  ifTok: ParsedToken | null,
  baseline: MutateBaseline,
  readScope: string,
  readFilters: JsonObject,
  targetKey: string,
  input: TransportInvocationInput,
  authzId: string,
  resolveScopeMeta: (s: string) => Promise<ScopeMetadata | null>,
  onProgress?: (event: TransportProgressEvent) => void,
): Promise<TransportInvocationResult | null> {
  if (ifTok !== null) {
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
  }
  const gateErr = await runGateStep(
    ctx,
    queryAcc,
    codec,
    crypto,
    readScope,
    readFilters,
    targetKey,
    input,
    onProgress,
    ifTok,
    baseline.meta,
    authzId,
  );
  if (gateErr !== null) return gateErr;
  if (ifTok === null) return null;
  const storeOwnsViews =
    ctx.config.store !== undefined && queryAcc.hooks.fetchBaseline === undefined && queryAcc.hooks.assertVisibility === undefined;
  if (storeOwnsViews && baseline.prevEntry === null && (ifTok.viewSig?.cutKey !== undefined || ifTok.viewSig?.afterKey !== undefined)) {
    return conflictResult("HIDDEN_TARGET", input.traceId, "ViewSig window unverifiable on cold cache");
  }
  const bareErr = await verifyBareTokenState(ifTok, baseline.prevEntry, input);
  if (bareErr !== null) return bareErr;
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
    authzId,
    resolveScopeMeta,
  );
  if (tokErr !== null) return tokErr;
  const issuedErr = checkIssuedViews(storeOwnsViews, ifTok, baseline, input);
  if (issuedErr !== null) return issuedErr;
  return checkRacyCasPrecondition(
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
}
