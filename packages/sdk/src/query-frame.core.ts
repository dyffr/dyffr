import { CodecError, type CodecInstance, type FrameResult, type ViewOptions } from "@dyffr/codec";
import {
  type BaselineEntry,
  type CryptoProvider,
  type EntityRecord,
  type EntitySnapshot,
  type FieldsLookup,
  type JsonObject,
  type ParsedToken,
  type ProtocolVersion,
  type ScopeMetadata,
  type TransportCapabilities,
  type TransportInvocationInput,
  type TransportInvocationResult,
  matchesDigestPrefix,
} from "@dyffr/contracts";
import type { MerkleAttestation } from "@dyffr/merkle";
import { formatViewSig, parseToken } from "@dyffr/viewsig";
import {
  buildPrevInput,
  failResult,
  ifNoneMatchCasFor,
  isNotModified,
  resolveRepairFrameEntities,
  tryFastUnchangedEligible,
} from "./query-pipeline.core";
import { handleNotModifiedQuery, shouldForceSnapshot } from "./query-steps.core";
import type { PipelineContext, QueryHandlerDef } from "./sdk.types";

export interface QueryPrepared<TEntity extends EntityRecord, TFilters extends EntityRecord> {
  readonly args: TFilters;
  readonly ver: ProtocolVersion;
  readonly crypto: CryptoProvider;
  readonly codec: CodecInstance<TEntity>;
  readonly authzId: string;
  readonly canonicalFilters: JsonObject;
  readonly scope: string;
  readonly sinceTok: ParsedToken | null;
  readonly sameScope: boolean;
  readonly meta: ScopeMetadata | null;
  readonly registry: FieldsLookup;
  readonly prevEntry: BaselineEntry | null;
  readonly have: MerkleAttestation | null;
}

type QueryFetchOutcome<TEntity extends EntityRecord> =
  | { readonly kind: "not_modified"; readonly result: TransportInvocationResult }
  | {
      readonly kind: "fetched";
      readonly snapshot: EntitySnapshot<TEntity>;
      readonly forceSnapshot: boolean;
      readonly canFast: boolean;
    };

type QueryStateOutcome =
  | { readonly kind: "error"; readonly result: TransportInvocationResult }
  | { readonly kind: "state"; readonly state: string };

type QueryFrameOutcome =
  | { readonly kind: "error"; readonly result: TransportInvocationResult }
  | { readonly kind: "frame"; readonly frame: FrameResult };

export async function fetchQuerySnapshot<TEntity extends EntityRecord, TFilters extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: QueryHandlerDef<TEntity, TFilters>,
  prepared: QueryPrepared<TEntity, TFilters>,
  input: TransportInvocationInput,
  view: ViewOptions<TEntity>,
): Promise<QueryFetchOutcome<TEntity>> {
  const forceSnapshot = shouldForceSnapshot(
    ctx,
    prepared.codec,
    prepared.prevEntry,
    prepared.sinceTok,
    prepared.sameScope,
    prepared.have,
    prepared.registry,
    def.priority,
  );
  const canFast = tryFastUnchangedEligible(prepared.codec, prepared.scope, prepared.sinceTok, prepared.sameScope, input, view);
  const fetched = await def.fetch({
    filters: prepared.args,
    ifNoneMatchCas: forceSnapshot ? undefined : ifNoneMatchCasFor(prepared.sinceTok, prepared.sameScope, canFast, prepared.prevEntry),
  });
  if (isNotModified(fetched)) {
    return {
      kind: "not_modified",
      result: await handleNotModifiedQuery(
        ctx,
        prepared.codec,
        prepared.scope,
        prepared.sinceTok,
        prepared.prevEntry,
        canFast,
        view,
        input.traceId,
        prepared.have,
        prepared.registry,
      ),
    };
  }
  return { kind: "fetched", snapshot: fetched, forceSnapshot, canFast };
}

export function hashQueryState<TEntity extends EntityRecord>(
  codec: CodecInstance<TEntity>,
  ver: ProtocolVersion,
  entities: readonly TEntity[],
  traceId: string,
): QueryStateOutcome {
  try {
    return { kind: "state", state: codec.hashState(ver, entities) };
  } catch (err) {
    if (err instanceof CodecError && err.code === "INVALID_CBOR") {
      return { kind: "error", result: failResult("INVALID_CBOR", err.message, traceId) };
    }
    throw err;
  }
}

export async function resolveFastPath<TEntity extends EntityRecord, TFilters extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  prepared: QueryPrepared<TEntity, TFilters>,
  input: TransportInvocationInput,
  view: ViewOptions<TEntity>,
  currState: string,
  snapshot: EntitySnapshot<TEntity>,
  forceSnapshot: boolean,
  canFast: boolean,
): Promise<TransportInvocationResult | null> {
  const sinceTok = prepared.sinceTok;
  if (
    canFast &&
    sinceTok !== null &&
    prepared.sameScope &&
    prepared.prevEntry !== null &&
    !forceSnapshot &&
    snapshot.cas === sinceTok.cas &&
    matchesDigestPrefix(sinceTok.state, currState)
  ) {
    return handleNotModifiedQuery(
      ctx,
      prepared.codec,
      prepared.scope,
      sinceTok,
      prepared.prevEntry,
      canFast,
      view,
      input.traceId,
      prepared.have,
      prepared.registry,
    );
  }
  if (canFast && sinceTok !== null) {
    const fast = prepared.codec.tryFrameUnchanged({
      scope: prepared.scope,
      since: sinceTok,
      currState,
      currCas: snapshot.cas,
      view,
      hasAttestation: prepared.have !== null,
    });
    if (fast !== null) return { outcome: "OK", exitCode: 0, frame: fast, renderEntities: fast.renderEntities };
  }
  return null;
}

export async function frameQuerySnapshot<TEntity extends EntityRecord, TFilters extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  prepared: QueryPrepared<TEntity, TFilters>,
  input: TransportInvocationInput,
  caps: TransportCapabilities,
  view: ViewOptions<TEntity>,
  currState: string,
  snapshot: EntitySnapshot<TEntity>,
  forceSnapshot: boolean,
): Promise<QueryFrameOutcome> {
  const frameEntities = resolveRepairFrameEntities(
    prepared.ver,
    ctx.policy,
    snapshot.entities,
    prepared.crypto,
    ctx.config.codec?.hasher,
    input.sync.repair,
    caps.merkle,
  );
  try {
    const framed = prepared.codec.frame({
      scope: prepared.scope,
      prev: buildPrevInput(prepared.prevEntry, prepared.sinceTok),
      curr: { state: currState, cas: snapshot.cas, entities: frameEntities, upstreamTruncated: snapshot.upstreamTruncated },
      view,
      forceSnapshot,
      hasAttestation: prepared.have !== null,
    });
    return { kind: "frame", frame: framed };
  } catch (err) {
    if (err instanceof CodecError && err.code === "INVALID_CBOR") {
      return { kind: "error", result: failResult("INVALID_CBOR", err.message, input.traceId) };
    }
    throw err;
  }
}

export function formatFrameViewSig(frame: FrameResult): string {
  const sig = frame.token !== null ? parseToken(frame.token).viewSig : null;
  return sig !== null ? formatViewSig(sig) : "";
}
