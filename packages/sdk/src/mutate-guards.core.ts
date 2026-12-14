import type { CodecInstance } from "@dyffr/codec";
import type {
  BaselineEntry,
  CryptoProvider,
  EntityRecord,
  JsonObject,
  ParsedToken,
  ScopeMetadata,
  TransportInvocationInput,
  TransportInvocationResult,
  TransportProgressEvent,
} from "@dyffr/contracts";
import {
  assertTokenScope,
  checkRacyCasPrecondition,
  checkVisibilityAndCas,
  runGateStep,
  verifyBareTokenState,
} from "./mutate-pipeline.core";
import { normalizeCanonicalJson } from "./query-pipeline.core";
import type { MutateHandlerDef, PipelineContext, RegisteredQueryAccessor } from "./sdk.types";

interface MutateBaseline {
  readonly resolvedScope: string;
  readonly meta: ScopeMetadata | null;
  readonly prevEntry: BaselineEntry | null;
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
  const gateErr = await runGateStep(ctx, queryAcc, codec, crypto, baseline.resolvedScope, readFilters, targetKey, input, onProgress);
  if (gateErr !== null) return gateErr;
  if (ifTok === null) return null;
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
