import { type CodecInstance, type ViewOptions, createCodec, projectPred } from "@dyffr/codec";
import type {
  BaselineEntry,
  CompiledEntityPolicy,
  CryptoProvider,
  EntityRecord,
  FieldsLookup,
  JsonValue,
  ParsedToken,
  ScopeMetadata,
  TransportInvocationResult,
} from "@dyffr/contracts";
import { type MerkleAttestation, computeAttestation, verifyHaveAttestation } from "@dyffr/merkle";
import { decodeFieldsTag } from "@dyffr/viewsig";
import { failResult, resolvePipelineCrypto } from "./query-pipeline.core";
import type { PipelineContext } from "./sdk.types";

function adaptPriority<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  priority: ViewOptions<TEntity>["priority"],
): ViewOptions<EntityRecord>["priority"] {
  if (typeof priority !== "function") return priority;
  const isEntity = (entity: EntityRecord): entity is TEntity => typeof entity[policy.keyField] === "string";
  return (entity: EntityRecord): number => (isEntity(entity) ? priority(entity) : 0);
}

export function shouldForceSnapshot<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  codec: CodecInstance<TEntity>,
  prevEntry: BaselineEntry | null,
  since: ParsedToken | null,
  sameScope: boolean,
  haveAttestation: MerkleAttestation | null,
  registry: FieldsLookup,
  priority: ViewOptions<TEntity>["priority"],
): boolean {
  if (since === null || !sameScope) return true;
  if (since.viewSig?.fieldsTag !== undefined && decodeFieldsTag(ctx.policy.knownPaths, since.viewSig.fieldsTag, registry) === null) {
    return true;
  }
  if (haveAttestation === null) return false;
  if (prevEntry === null) return true;
  const slice = codec.slice({
    entities: prevEntry.entities,
    viewSig: since.viewSig,
    priority,
    fieldsRegistry: registry,
    alreadyProjected: true,
  });
  const expected = computeAttestation(ctx.config.version, slice, ctx.policy.keyField, ctx.config.codec?.hasher);
  return !verifyHaveAttestation(expected, haveAttestation);
}

export async function handleNotModifiedQuery<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  codec: CodecInstance<TEntity>,
  scope: string,
  since: ParsedToken | null,
  prevEntry: BaselineEntry | null,
  canFast: boolean,
  view: ViewOptions<TEntity>,
  traceId: string,
  haveAttestation: MerkleAttestation | null,
  registry: FieldsLookup,
): Promise<TransportInvocationResult> {
  if (since === null) return failResult("STALE_BASELINE", "NotModified without token", traceId, true);
  const forceSnapshot = shouldForceSnapshot(ctx, codec, prevEntry, since, true, haveAttestation, registry, view.priority);
  if (!forceSnapshot && canFast) {
    const fast = codec.tryFrameUnchanged({
      scope,
      since,
      currState: since.state,
      currCas: since.cas,
      view,
      hasAttestation: haveAttestation !== null,
    });
    if (fast !== null) return { outcome: "OK", exitCode: 0, frame: fast, renderEntities: fast.renderEntities };
  }
  if (prevEntry === null) return failResult("STALE_BASELINE", "NotModified without cached baseline", traceId, true);
  const recCodec = createCodec<EntityRecord>(ctx.policy, {
    ...ctx.config.codec,
    crypto: resolvePipelineCrypto(ctx),
    protocolVer: ctx.config.version,
  });
  const recView: ViewOptions<EntityRecord> = { ...view, priority: adaptPriority(ctx.policy, view.priority) };
  const framed = recCodec.frame({
    scope,
    prev: {
      state: prevEntry.stateDigest,
      cas: since.cas,
      entities: prevEntry.entities,
      viewSig: since.viewSig,
      alreadyProjected: true,
    },
    curr: { state: prevEntry.stateDigest, cas: since.cas, entities: prevEntry.entities, alreadyProjected: true },
    view: recView,
    forceSnapshot,
    hasAttestation: haveAttestation !== null,
  });
  return { outcome: "OK", exitCode: 0, frame: framed, renderEntities: framed.renderEntities };
}

interface QueryPersistInput<TEntity extends EntityRecord> {
  readonly ctx: PipelineContext<TEntity>;
  readonly scope: string;
  readonly command: string;
  readonly filters: JsonValue;
  readonly authzId: string;
  readonly schemaHash: string;
  readonly currState: string;
  readonly cas: string;
  readonly entities: readonly TEntity[];
  readonly crypto: CryptoProvider;
  readonly meta: ScopeMetadata | null;
  readonly fieldsEntry: readonly [string, readonly string[]] | undefined;
  readonly skipBaseline?: boolean | undefined;
  readonly viewSigStr?: string | undefined;
}

export async function persistQueryMetaAndBaseline<TEntity extends EntityRecord>(input: QueryPersistInput<TEntity>): Promise<void> {
  const store = input.ctx.config.store;
  if (store === undefined) return;
  const ver = input.ctx.config.version;
  if (!input.skipBaseline) {
    await store.baselines.putBaseline({
      protocolVer: ver,
      scope: input.scope,
      stateDigest: input.currState,
      cas: input.cas,
      entities: input.entities.map((e) => projectPred(input.ctx.policy, e, input.crypto)),
    });
  }
  const knownFields =
    input.fieldsEntry !== undefined
      ? { ...(input.meta?.known_fields ?? {}), [input.fieldsEntry[0]]: input.fieldsEntry[1] }
      : input.meta?.known_fields;
  const prevViews = input.meta?.issued_views ?? {};
  const existingForState = prevViews[input.currState] ?? [];
  const issuedViews =
    input.viewSigStr !== undefined && !input.skipBaseline
      ? {
          ...prevViews,
          [input.currState]: existingForState.includes(input.viewSigStr) ? existingForState : [...existingForState, input.viewSigStr],
        }
      : input.meta?.issued_views;
  await store.baselines.putScopeMeta(ver, input.scope, {
    scope: input.scope,
    command: input.command,
    canonical_filters: input.filters,
    authz_identity: input.authzId,
    schema_hash: input.schemaHash,
    known_fields: knownFields,
    issued_views: issuedViews,
  });
}
