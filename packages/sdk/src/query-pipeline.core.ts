import { type CodecInstance, type FramePrevInput, type ViewOptions, createCodec, encodeCanonicalCbor, projectSync } from "@dyffr/codec";
import {
  type AuthzIdentity,
  type BaselineEntry,
  type Blake3Hasher,
  type CompiledEntityPolicy,
  type CryptoProvider,
  type EntityRecord,
  type JsonObject,
  type ParsedToken,
  type ProtocolVersion,
  type ScopeMetadata,
  type StoreBundle,
  type TransportCapabilities,
  type TransportInvocationInput,
  type TransportInvocationResult,
  ViewSigError,
  blake3Digest,
  encodeBase64Url,
  isJsonArray,
  isJsonObject,
  parseJsonValue,
  validateAxisRequest,
} from "@dyffr/contracts";
import { type MerkleAttestation, buildMerkleTrie, extractRepairSubtree, parseHaveAttestation } from "@dyffr/merkle";
import { createDefaultCryptoProvider, createMemoryStore } from "@dyffr/store";
import { createFieldsRegistry, decodeFieldsTag, parseToken, percentDecodeTokenPart } from "@dyffr/viewsig";
import type { DriverNotModified, DriverReadHooks, MutateStep, PipelineContext, QueryHandlerDef } from "./sdk.types";

export function validateAxisCapabilities(
  caps: TransportCapabilities,
  kind: "query" | "mutate",
  input: TransportInvocationInput,
): TransportInvocationResult | null {
  const err = validateAxisRequest(caps, kind, input.sync);
  if (err !== null) return failResult(err.code, err.message, input.traceId);
  const fields = input.sync.fields;
  if (
    fields !== undefined &&
    (!isJsonArray(fields) || fields.length === 0 || !fields.every((f) => typeof f === "string" && f.length > 0))
  ) {
    return failResult("INVALID_ARGS", "sync.fields must be a non-empty string array", input.traceId);
  }
  return null;
}

export function decodeAfterCursor(rawAfter: string | undefined): string | undefined {
  if (rawAfter === undefined || !rawAfter.includes("%")) return rawAfter;
  try {
    return percentDecodeTokenPart(rawAfter);
  } catch {
    return rawAfter;
  }
}

export function resolveViewOptionsFromToken(
  policy: CompiledEntityPolicy<EntityRecord>,
  ifTok: ParsedToken | null,
  meta: ScopeMetadata | null,
  sync: TransportInvocationInput["sync"],
  priority: ViewOptions<EntityRecord>["priority"],
): ViewOptions<EntityRecord> {
  const registry = createFieldsRegistry(meta?.known_fields);
  const decodedFields =
    ifTok?.viewSig?.fieldsTag !== undefined
      ? (decodeFieldsTag(policy.knownPaths, ifTok.viewSig.fieldsTag, registry) ?? undefined)
      : undefined;
  return {
    fields: sync.fields ?? decodedFields,
    budget: sync.budget,
    after: decodeAfterCursor(sync.after) ?? ifTok?.viewSig?.afterKey,
    cutKey: sync.budget === undefined ? ifTok?.viewSig?.cutKey : undefined,
    format: sync.format,
    priority,
    fieldsRegistry: registry,
  };
}

export function failResult(code: string, hint: string, traceId: string, retryable = false): TransportInvocationResult {
  return { outcome: "ERROR", exitCode: 1, error: { code, retryable, trace_id: traceId, hint } };
}

export function resolvePipelineCrypto<TEntity extends EntityRecord>(ctx: PipelineContext<TEntity>): CryptoProvider {
  return ctx.config.codec?.crypto ?? ctx.config.store?.crypto ?? createDefaultCryptoProvider(ctx.config.name);
}

export function normalizeCanonicalJson(value: EntityRecord): JsonObject {
  const parsed = parseJsonValue(JSON.stringify(value));
  return parsed !== null && isJsonObject(parsed) ? parsed : {};
}

export function authzDigest(authz: AuthzIdentity): string {
  return encodeBase64Url(blake3Digest(encodeCanonicalCbor([authz.principal, authz.scope]), 16));
}

export function isNotModified(res: { readonly notModified: true } | object): res is DriverNotModified {
  return "notModified" in res && res.notModified === true;
}

export function tryFastUnchangedEligible<TEntity extends EntityRecord>(
  codec: CodecInstance<TEntity>,
  scope: string,
  since: ParsedToken | null,
  sameScope: boolean,
  input: TransportInvocationInput,
  view: ViewOptions<TEntity>,
): boolean {
  if (!sameScope || since === null || input.sync.have !== undefined) return false;
  return codec.canTryUnchanged({ scope, since, view, hasAttestation: false });
}

export function loadPrevEntry<TEntity extends EntityRecord, TFilters extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: QueryHandlerDef<TEntity, TFilters>,
  ver: ProtocolVersion,
  scope: string,
  since: ParsedToken | null,
  sameScope: boolean,
): Promise<BaselineEntry | null> {
  if (!sameScope || since === null) return Promise.resolve(null);
  if (def.fetchBaseline !== undefined) {
    return def
      .fetchBaseline(ver, scope, since.state)
      .then((entities) => (entities !== null ? { protocolVer: ver, scope, stateDigest: since.state, cas: since.cas, entities } : null));
  }
  if (ctx.config.store !== undefined) return ctx.config.store.baselines.getBaseline(ver, scope, since.state);
  return lookupGateAnchorBaseline(ctx.config, ver, scope, since.state);
}

const gateAnchorStores = new WeakMap<object, StoreBundle>();

export function resolveGateAnchorStore<TEntity extends EntityRecord>(ctx: PipelineContext<TEntity>): StoreBundle {
  const existing = ctx.config.store;
  if (existing !== undefined) return existing;
  let anchor = gateAnchorStores.get(ctx.config);
  if (anchor === undefined) {
    anchor = createMemoryStore();
    gateAnchorStores.set(ctx.config, anchor);
  }
  return anchor;
}

function lookupGateAnchorBaseline<TEntity extends EntityRecord>(
  config: PipelineContext<TEntity>["config"],
  ver: ProtocolVersion,
  scope: string,
  state: string,
): Promise<BaselineEntry | null> {
  const anchor = gateAnchorStores.get(config);
  return anchor !== undefined ? anchor.baselines.getBaseline(ver, scope, state) : Promise.resolve(null);
}

export function parseSinceToken(input: TransportInvocationInput): MutateStep<ParsedToken | null> {
  if (input.sync.since === undefined) return { value: null };
  try {
    return { value: parseToken(input.sync.since) };
  } catch (err) {
    return { error: failResult(err instanceof ViewSigError ? err.code : "INVALID_TOKEN", "Invalid --since token", input.traceId) };
  }
}

export function parseHaveToken(input: TransportInvocationInput): MutateStep<MerkleAttestation | null> {
  if (input.sync.have === undefined) return { value: null };
  try {
    return { value: parseHaveAttestation(input.sync.have) };
  } catch {
    return { error: failResult("INVALID_ATTESTATION", "Invalid --have attestation", input.traceId) };
  }
}

export async function resolveScopeMetaFor<TEntity extends EntityRecord>(
  hooks: Pick<DriverReadHooks<TEntity>, "resolveScopeMeta">,
  store: StoreBundle | undefined,
  ver: ProtocolVersion,
  scope: string,
): Promise<ScopeMetadata | null> {
  if (hooks.resolveScopeMeta !== undefined) return hooks.resolveScopeMeta(scope);
  return store !== undefined ? store.baselines.getScopeMeta(ver, scope) : null;
}

export function ifNoneMatchCasFor(
  since: ParsedToken | null,
  sameScope: boolean,
  canFast: boolean,
  prevEntry: BaselineEntry | null,
): string | undefined {
  if (since === null || !sameScope) return undefined;
  if (canFast) return since.cas;
  if (prevEntry !== null && since.viewSig?.cutKey === undefined && since.viewSig?.afterKey === undefined) return since.cas;
  return undefined;
}

export function buildPrevInput(prevEntry: BaselineEntry | null, since: ParsedToken | null): FramePrevInput | null {
  if (prevEntry === null || since === null) return null;
  return { state: prevEntry.stateDigest, cas: since.cas, entities: prevEntry.entities, viewSig: since.viewSig, alreadyProjected: true };
}

export function createQueryCodec<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  crypto: CryptoProvider,
): CodecInstance<TEntity> {
  return createCodec(ctx.policy, { ...ctx.config.codec, crypto, protocolVer: ctx.config.version });
}

export function resolveRepairFrameEntities<TEntity extends EntityRecord>(
  ver: ProtocolVersion,
  policy: CompiledEntityPolicy<TEntity>,
  entities: readonly TEntity[],
  crypto: CryptoProvider,
  hasher: Blake3Hasher | undefined,
  repair: string | undefined,
  merkleCapable: boolean,
): readonly TEntity[] {
  if (!merkleCapable || repair === undefined) return entities;
  const trie = buildMerkleTrie(
    ver,
    entities.map((e) => projectSync(policy, e, crypto)),
    policy.keyField,
    hasher,
  );
  const sub = extractRepairSubtree(trie, repair, hasher);
  const repairedKeys = new Set(sub.entities.map((e) => e[policy.keyField]).filter((k): k is string => typeof k === "string"));
  return entities.filter((e) => {
    const k = e[policy.keyField];
    return typeof k === "string" && repairedKeys.has(k);
  });
}
