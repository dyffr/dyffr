import {
  type CompiledEntityPolicy,
  type CryptoProvider,
  type EntityRecord,
  type EntityValue,
  type FieldClass,
  type JsonObject,
  type JsonValue,
  isJsonArray,
  isJsonObject,
} from "@dyffr/contracts";
import { CodecError } from "../errors.types";

type ProjectionMode = "sync" | "pred" | "cas" | "render";

interface ProjectionDeps<TEntity extends EntityRecord> {
  readonly classifyPath: (policy: CompiledEntityPolicy<TEntity>, path: string) => FieldClass;
  readonly matchesPattern: (pattern: string, normPath: string) => boolean;
}

interface ProjectionCtx<TEntity extends EntityRecord> {
  readonly policy: CompiledEntityPolicy<TEntity>;
  readonly crypto: CryptoProvider;
  readonly mode: ProjectionMode;
  readonly alreadyProjected: boolean;
  readonly deps: ProjectionDeps<TEntity>;
}

const SKIPPED_CLASSES_BY_MODE: Readonly<Record<ProjectionMode, readonly FieldClass[]>> = {
  sync: ["volatile", "noise"],
  pred: ["noise"],
  cas: ["noise"],
  render: [],
};

function isWritableVolatile<TEntity extends EntityRecord>(ctx: ProjectionCtx<TEntity>, path: string): boolean {
  for (const pattern of ctx.policy.writableVolatile) {
    if (ctx.deps.matchesPattern(pattern, path)) return true;
  }
  return false;
}

function shouldIncludeClass<TEntity extends EntityRecord>(ctx: ProjectionCtx<TEntity>, fieldClass: FieldClass, path: string): boolean {
  if (SKIPPED_CLASSES_BY_MODE[ctx.mode].includes(fieldClass)) return false;
  if (ctx.mode === "cas" && fieldClass === "volatile") return isWritableVolatile(ctx, path);
  return true;
}

function projectSecret<TEntity extends EntityRecord>(ctx: ProjectionCtx<TEntity>, value: JsonValue, path: string): string {
  if (ctx.mode === "render") return "[REDACTED]";
  const raw = typeof value === "string" ? value : JSON.stringify(value);
  if (ctx.alreadyProjected && raw.startsWith("hmac:")) return raw;
  if (ctx.mode === "cas" && ctx.crypto.versionId !== undefined) return ctx.crypto.versionId(raw);
  return ctx.crypto.hmac(raw, path);
}

function stripSubKey(item: JsonObject, subKeyField: string): EntityRecord {
  const rest: [string, EntityValue][] = [];
  for (const [k, v] of Object.entries(item)) {
    if (k !== subKeyField) rest.push([k, v]);
  }
  return Object.fromEntries(rest);
}

function projectKeyedCollection<TEntity extends EntityRecord>(
  ctx: ProjectionCtx<TEntity>,
  items: readonly JsonValue[] | JsonObject,
  subKeyField: string,
  path: string,
): JsonObject {
  const entries: [string, JsonValue][] = [];
  if (isJsonArray(items)) {
    for (const item of items) {
      if (!isJsonObject(item)) throw new CodecError("INVALID_ENTITY_KEY", `Keyed map "${path}" element must be object`);
      const subKey = item[subKeyField];
      if (typeof subKey !== "string" || subKey.length === 0) {
        throw new CodecError("INVALID_ENTITY_KEY", `Keyed map "${path}" missing "${subKeyField}"`);
      }
      entries.push([subKey, projectObject(ctx, stripSubKey(item, subKeyField), `${path}.${subKey}`)]);
    }
    return Object.fromEntries(entries);
  }
  for (const [subKey, item] of Object.entries(items)) {
    if (!isJsonObject(item)) {
      const projected = projectValue(ctx, item, `${path}.${subKey}`);
      if (projected !== undefined) entries.push([subKey, projected]);
      continue;
    }
    entries.push([subKey, projectObject(ctx, stripSubKey(item, subKeyField), `${path}.${subKey}`)]);
  }
  return Object.fromEntries(entries);
}

function projectValue<TEntity extends EntityRecord>(ctx: ProjectionCtx<TEntity>, value: EntityValue, path: string): JsonValue | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new CodecError("INVALID_NUMBER", `Non-finite number at "${path}"`);
  }
  const fieldClass = ctx.deps.classifyPath(ctx.policy, path);
  if (fieldClass === "secret") return projectSecret(ctx, value, path);
  const subKeyField = ctx.policy.keyedMaps[path];
  if (subKeyField !== undefined && (isJsonArray(value) || isJsonObject(value))) {
    return projectKeyedCollection(ctx, value, subKeyField, path);
  }
  if (isJsonArray(value)) return projectArray(ctx, value, path);
  if (isJsonObject(value)) return projectObject(ctx, value, path);
  return value;
}

function projectArray<TEntity extends EntityRecord>(
  ctx: ProjectionCtx<TEntity>,
  items: readonly JsonValue[],
  path: string,
): readonly JsonValue[] {
  const out: JsonValue[] = [];
  for (const item of items) {
    const projected = projectValue(ctx, item, path);
    if (projected !== undefined) out.push(projected);
  }
  return out;
}

function projectObject<TEntity extends EntityRecord>(ctx: ProjectionCtx<TEntity>, obj: EntityRecord, prefix: string): JsonObject {
  const entries: [string, JsonValue][] = [];
  for (const [key, rawVal] of Object.entries(obj)) {
    if (rawVal === undefined) continue;
    const childPath = prefix.length === 0 ? key : `${prefix}.${key}`;
    const fieldClass = ctx.deps.classifyPath(ctx.policy, childPath);
    if (!shouldIncludeClass(ctx, fieldClass, childPath)) continue;
    const projected = projectValue(ctx, rawVal, childPath);
    if (projected !== undefined) entries.push([key, projected]);
  }
  return Object.fromEntries(entries);
}

function readEntityKey(obj: EntityRecord, keyField: string): EntityValue {
  const segments = keyField.split(".");
  let curr: EntityValue = obj[segments[0] ?? ""];
  for (const seg of segments.slice(1)) {
    if (curr === undefined || !isJsonObject(curr)) return undefined;
    curr = curr[seg];
  }
  return curr;
}

function runProjection<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: EntityRecord,
  crypto: CryptoProvider,
  mode: ProjectionMode,
  alreadyProjected: boolean,
  deps: ProjectionDeps<TEntity>,
): JsonObject {
  const keyVal = readEntityKey(entity, policy.keyField);
  if (typeof keyVal !== "string" || keyVal.length === 0) {
    throw new CodecError("INVALID_ENTITY_KEY", `Entity missing string primary key "${policy.keyField}"`);
  }
  return projectObject({ policy, crypto, mode, alreadyProjected, deps }, entity, "");
}

const NOOP_CRYPTO: CryptoProvider = { hmac: () => "[REDACTED]" };

export function projectSyncCore<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: EntityRecord,
  crypto: CryptoProvider,
  deps: ProjectionDeps<TEntity>,
  alreadyProjected = false,
): JsonObject {
  return runProjection(policy, entity, crypto, "sync", alreadyProjected, deps);
}

export function projectPredCore<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: EntityRecord,
  crypto: CryptoProvider,
  deps: ProjectionDeps<TEntity>,
  alreadyProjected = false,
): JsonObject {
  return runProjection(policy, entity, crypto, "pred", alreadyProjected, deps);
}

export function projectCasCore<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: EntityRecord,
  crypto: CryptoProvider,
  deps: ProjectionDeps<TEntity>,
  alreadyProjected = false,
): JsonObject {
  return runProjection(policy, entity, crypto, "cas", alreadyProjected, deps);
}

export function projectRenderCore<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: EntityRecord,
  deps: ProjectionDeps<TEntity>,
): JsonObject {
  return runProjection(policy, entity, NOOP_CRYPTO, "render", false, deps);
}
