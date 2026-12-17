import { type CodecInstance, projectCas } from "@dyffr/codec";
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
  type ViewSig,
  ViewSigError,
  jsonValuesEqual,
} from "@dyffr/contracts";
import { GateError, waitForGate } from "@dyffr/gate";
import { formatViewSig, parseToken } from "@dyffr/viewsig";
import { conflictResult } from "./mutate.types";
import { failResult, isNotModified, resolveGateAnchorStore, resolveViewOptionsFromToken } from "./query-pipeline.core";
import { persistQueryMetaAndBaseline } from "./query-steps.core";
import type { PipelineContext, RegisteredQueryAccessor } from "./sdk.types";

type WindowStep =
  | { readonly kind: "conflict"; readonly result: TransportInvocationResult }
  | { readonly kind: "window"; readonly inWindow: boolean | undefined };

interface GateStepArgs<TEntity extends EntityRecord> {
  ctx: PipelineContext<TEntity>;
  queryAcc: RegisteredQueryAccessor;
  codec: CodecInstance<EntityRecord>;
  crypto: CryptoProvider;
  readScope: string;
  readFilters: JsonObject;
  targetKey: string;
  input: TransportInvocationInput;
  onProgress: ((event: TransportProgressEvent) => void) | undefined;
  ifTok: ParsedToken | null;
  meta: ScopeMetadata | null;
  authzId: string;
}

export async function runGateStepImpl<TEntity extends EntityRecord>(
  args: GateStepArgs<TEntity>,
): Promise<TransportInvocationResult | null> {
  const { ctx, queryAcc, codec, crypto, readScope, readFilters, targetKey, input, onProgress, ifTok, meta, authzId } = args;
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
  ifTok: ParsedToken | null,
  prevEntry: BaselineEntry | null,
  meta: ScopeMetadata | null,
  priority: RegisteredQueryAccessor["priority"],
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

interface RacyCasArgs<TEntity extends EntityRecord> {
  ctx: PipelineContext<TEntity>;
  queryAcc: RegisteredQueryAccessor;
  codec: CodecInstance<EntityRecord>;
  crypto: CryptoProvider;
  ifTok: ParsedToken;
  scope: string;
  filters: JsonObject;
  prevEntry: BaselineEntry | null;
  targetKey: string;
  hasNativeCas: boolean | undefined;
  input: TransportInvocationInput;
}

export async function checkRacyCasPreconditionImpl<TEntity extends EntityRecord>(
  args: RacyCasArgs<TEntity>,
): Promise<TransportInvocationResult | null> {
  const { ctx, queryAcc, codec, crypto, ifTok, scope, filters, prevEntry, targetKey, hasNativeCas, input } = args;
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

export async function resolveCachedWindow<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  queryAcc: RegisteredQueryAccessor,
  codec: CodecInstance<EntityRecord>,
  ifTok: ParsedToken,
  viewSig: ViewSig,
  scope: string,
  filters: JsonObject,
  prevEntry: BaselineEntry,
  targetKey: string,
  meta: ScopeMetadata | null,
  input: TransportInvocationInput,
): Promise<WindowStep> {
  if (input.sync.opId === undefined && ifTok.scope !== null) {
    const live = await queryAcc.fetch(filters);
    if (!isNotModified(live) && live.cas !== ifTok.cas) {
      return {
        kind: "conflict",
        result: divergenceConflict(ctx, codec, scope, ifTok.cas, live.cas, live.entities, input, ifTok, prevEntry, meta, queryAcc.priority),
      };
    }
  }
  const status = codec.checkWindow({
    entities: prevEntry.entities,
    viewSig,
    priority: queryAcc.priority,
    targetKey,
    alreadyProjected: true,
  });
  if (status === "missing_bound") throw new ViewSigError("HIDDEN_TARGET", `Window bound missing for ${targetKey}`);
  if (status !== "in") {
    return { kind: "conflict", result: conflictResult("HIDDEN_TARGET", input.traceId, `Window bound excludes target ${targetKey}`) };
  }
  return { kind: "window", inWindow: true };
}

export async function resolveColdWindow<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  queryAcc: RegisteredQueryAccessor,
  codec: CodecInstance<EntityRecord>,
  ifTok: ParsedToken,
  viewSig: ViewSig,
  scope: string,
  filters: JsonObject,
  targetKey: string,
  meta: ScopeMetadata | null,
  input: TransportInvocationInput,
): Promise<WindowStep> {
  const keys = [targetKey, viewSig.afterKey, viewSig.cutKey].filter((k): k is string => k !== undefined);
  const live = await queryAcc.fetch(filters, keys);
  if (isNotModified(live)) return { kind: "window", inWindow: undefined };
  if (live.cas !== ifTok.cas) {
    return {
      kind: "conflict",
      result: divergenceConflict(ctx, codec, scope, ifTok.cas, live.cas, live.entities, input, ifTok, null, meta, queryAcc.priority),
    };
  }
  const status = codec.checkWindow({
    entities: live.entities,
    viewSig,
    priority: queryAcc.priority,
    targetKey,
  });
  if (status === "missing_bound") {
    return {
      kind: "conflict",
      result: divergenceConflict(ctx, codec, scope, ifTok.cas, live.cas, live.entities, input, ifTok, null, meta, queryAcc.priority),
    };
  }
  if (status !== "in") {
    return { kind: "conflict", result: conflictResult("HIDDEN_TARGET", input.traceId, `Window bound excludes target ${targetKey}`) };
  }
  return { kind: "window", inWindow: true };
}

export function viewSigErrorResult(
  err: ViewSigError,
  viewSig: ViewSig,
  requiredFields: readonly string[],
  input: TransportInvocationInput,
): TransportInvocationResult | null {
  if (
    err.code === "UNKNOWN_FIELDS_DIGEST" &&
    requiredFields.length === 0 &&
    viewSig.cutKey === undefined &&
    viewSig.afterKey === undefined
  ) {
    return null;
  }
  return conflictResult(err.code, input.traceId, err.message);
}
