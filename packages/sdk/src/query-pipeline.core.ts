import { type CodecInstance, type FramePrevInput, classifyPath, createCodec } from "@dyffr/codec";
import {
  type AuthzIdentity,
  type BaselineEntry,
  type CryptoProvider,
  type EntityRecord,
  type JsonObject,
  type ParsedToken,
  type ProtocolVersion,
  type ScopeMetadata,
  type TransportCapabilities,
  type TransportInvocationInput,
  type TransportInvocationResult,
  ViewSigError,
  blake3Digest,
  encodeBase64Url,
  encodeUtf8,
  isJsonObject,
  parseJsonValue,
} from "@dyffr/contracts";
import { createDefaultCryptoProvider } from "@dyffr/store";
import { parseToken } from "@dyffr/viewsig";
import type { DriverNotModified, MutateStep, PipelineContext, QueryHandlerDef } from "./sdk.types";

export function validateAxisCapabilities(caps: TransportCapabilities, input: TransportInvocationInput): TransportInvocationResult | null {
  const s = input.sync;
  if (!caps.baseline && s.since !== undefined) return failResult("CAPABILITY_DISABLED", "Baseline sync disabled", input.traceId);
  if (!caps.merkle && (s.have !== undefined || s.repair !== undefined)) {
    return failResult("CAPABILITY_DISABLED", "Merkle attestation disabled", input.traceId);
  }
  if (!caps.wal && s.opId !== undefined) return failResult("CAPABILITY_DISABLED", "Intent WAL disabled", input.traceId);
  if (!caps.gate && (s.until !== undefined || s.timeoutMs !== undefined || s.progressFd !== undefined)) {
    return failResult("CAPABILITY_DISABLED", "Predicate gate disabled", input.traceId);
  }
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
  return encodeBase64Url(blake3Digest(encodeUtf8(`${authz.principal}\0${String(authz.scope)}`), 16));
}

export function isNotModified(res: { readonly notModified: true } | object): res is DriverNotModified {
  return "notModified" in res && res.notModified === true;
}

export function tryFastUnchangedEligible<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  input: TransportInvocationInput,
  since: ParsedToken | null,
  sameScope: boolean,
): boolean {
  if (!sameScope || since === null || input.sync.have !== undefined || input.sync.repair !== undefined) return false;
  if (input.sync.budget !== undefined || since.viewSig?.cutKey !== undefined) return false;
  if ((input.sync.after ?? undefined) !== since.viewSig?.afterKey) return false;
  for (const f of input.sync.fields ?? []) {
    if (classifyPath(ctx.policy, f) === "volatile") return false;
  }
  return true;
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

export async function resolveQueryScopeMeta<TEntity extends EntityRecord, TFilters extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: QueryHandlerDef<TEntity, TFilters>,
  ver: ProtocolVersion,
  scope: string,
): Promise<ScopeMetadata | null> {
  if (def.resolveScopeMeta !== undefined) return def.resolveScopeMeta(scope);
  const store = ctx.config.store;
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
  return { state: prevEntry.stateDigest, cas: prevEntry.cas, entities: prevEntry.entities, viewSig: since.viewSig };
}

export function createQueryCodec<TEntity extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  crypto: CryptoProvider,
): CodecInstance<TEntity> {
  return createCodec(ctx.policy, { ...ctx.config.codec, crypto, protocolVer: ctx.config.version });
}
