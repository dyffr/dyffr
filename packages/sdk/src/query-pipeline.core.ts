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
  isJsonObject,
  parseJsonValue,
  validateAxisRequest,
} from "@dyffr/contracts";
import { type MerkleAttestation, buildMerkleTrie, extractRepairSubtree, parseHaveAttestation } from "@dyffr/merkle";
import { createDefaultCryptoProvider } from "@dyffr/store";
import { parseToken } from "@dyffr/viewsig";
import type { DriverNotModified, DriverReadHooks, MutateStep, PipelineContext, QueryHandlerDef } from "./sdk.types";

export function validateAxisCapabilities(
  caps: TransportCapabilities,
  kind: "query" | "mutate",
  input: TransportInvocationInput,
): TransportInvocationResult | null {
  const err = validateAxisRequest(caps, kind, input.sync);
  if (err !== null) return failResult(err.code, err.message, input.traceId);
  return null;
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

export async function loadPrevEntry<TEntity extends EntityRecord, TFilters extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: QueryHandlerDef<TEntity, TFilters>,
  ver: ProtocolVersion,
  scope: string,
  since: ParsedToken | null,
  sameScope: boolean,
): Promise<BaselineEntry | null> {
  if (!sameScope || since === null) return null;
  if (def.fetchBaseline !== undefined) {
    const entities = await def.fetchBaseline(ver, scope, since.state);
    return entities !== null ? { protocolVer: ver, scope, stateDigest: since.state, cas: since.cas, entities } : null;
  }
  return ctx.config.store ? ctx.config.store.baselines.getBaseline(ver, scope, since.state) : null;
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
  if (since !== null && sameScope && (canFast || prevEntry !== null)) return since.cas;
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
