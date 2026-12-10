import { type CodecInstance, type ViewOptions, createCodec, projectPred } from "@dyffr/codec";
import type {
  BaselineEntry,
  CryptoProvider,
  EntityRecord,
  FieldsLookup,
  JsonValue,
  ParsedToken,
  ScopeMetadata,
  TransportInvocationInput,
  TransportInvocationResult,
} from "@dyffr/contracts";
import { computeAttestation, parseHaveAttestation, verifyHaveAttestation } from "@dyffr/merkle";
import { decodeFieldsTag } from "@dyffr/viewsig";
import { failResult, resolvePipelineCrypto } from "./query-pipeline.core";
import type { PipelineContext } from "./sdk.types";

export function shouldForceSnapshot<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  codec: CodecInstance<TEntity>,
  prevEntry: BaselineEntry | null,
  since: ParsedToken | null,
  sameScope: boolean,
  input: TransportInvocationInput,
  registry: FieldsLookup,
  priority: ViewOptions<TEntity>["priority"],
): boolean {
  if (since === null || !sameScope) return true;
  if (since.viewSig?.fieldsTag !== undefined && decodeFieldsTag(ctx.policy.knownPaths, since.viewSig.fieldsTag, registry) === null) {
    return true;
  }
  if (input.sync.have === undefined) return false;
  if (prevEntry === null) return true;
  try {
    const slice = codec.slice({
      entities: prevEntry.entities,
      viewSig: since.viewSig,
      priority,
      fieldsRegistry: registry,
      alreadyProjected: true,
    });
    const expected = computeAttestation(ctx.config.version, slice, ctx.policy.keyField, since.viewSig, ctx.config.codec?.hasher);
    return !verifyHaveAttestation(expected, parseHaveAttestation(input.sync.have));
  } catch {
    return true;
  }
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
): Promise<TransportInvocationResult> {
  if (since === null) return failResult("STALE_BASELINE", "NotModified without token", traceId, true);
  if (canFast) {
    const fast = codec.tryFrameUnchanged({ scope, since, currState: since.state, currCas: since.cas, view });
    if (fast !== null) return { outcome: "OK", exitCode: 0, frame: fast, renderEntities: fast.renderEntities };
  }
  if (prevEntry === null) return failResult("STALE_BASELINE", "NotModified without cached baseline", traceId, true);
  const recCodec = createCodec<EntityRecord>(ctx.policy, {
    ...ctx.config.codec,
    crypto: resolvePipelineCrypto(ctx),
    protocolVer: ctx.config.version,
  });
  const recView: ViewOptions<EntityRecord> = { ...view, priority: undefined };
  const framed = recCodec.frame({
    scope,
    prev: {
      state: prevEntry.stateDigest,
      cas: prevEntry.cas,
      entities: prevEntry.entities,
      viewSig: since.viewSig,
      alreadyProjected: true,
    },
    curr: { state: prevEntry.stateDigest, cas: since.cas, entities: prevEntry.entities, alreadyProjected: true },
    view: recView,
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
}

export async function persistQueryMetaAndBaseline<TEntity extends EntityRecord>(input: QueryPersistInput<TEntity>): Promise<void> {
  const store = input.ctx.config.store;
  if (store === undefined) return;
  const ver = input.ctx.config.version;
  await store.baselines.putBaseline({
    protocolVer: ver,
    scope: input.scope,
    stateDigest: input.currState,
    cas: input.cas,
    entities: input.entities.map((e) => projectPred(input.ctx.policy, e, input.crypto)),
  });
  const knownFields =
    input.fieldsEntry !== undefined
      ? { ...(input.meta?.known_fields ?? {}), [input.fieldsEntry[0]]: input.fieldsEntry[1] }
      : input.meta?.known_fields;
  await store.baselines.putScopeMeta(ver, input.scope, {
    scope: input.scope,
    command: input.command,
    canonical_filters: input.filters,
    authz_identity: input.authzId,
    schema_hash: input.schemaHash,
    known_fields: knownFields,
  });
}
