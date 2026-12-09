import type { CompiledEntityPolicy, EntityPolicyConfig, EntityPolicyIr, EntityRecord, FieldClass } from "@dyffr/contracts";
import { CodecError } from "../errors.types";

function normalizeDotPath(path: string): string {
  const stripped = path.startsWith("/") ? path.slice(1) : path;
  return stripped.replaceAll("/", ".");
}

function registerClassList(
  target: Readonly<Record<string, FieldClass>>,
  paths: readonly string[] | undefined,
  fieldClass: FieldClass,
): Record<string, FieldClass> {
  const additions: Record<string, FieldClass> = {};
  for (const rawPath of paths ?? []) {
    const path = normalizeDotPath(rawPath);
    const existing = target[path];
    if (existing !== undefined && existing !== fieldClass) {
      throw new CodecError("INVALID_POLICY", `Conflicting field classifications for path "${path}": ${existing} vs ${fieldClass}`);
    }
    additions[path] = fieldClass;
  }
  return { ...target, ...additions };
}

export function matchesFieldPatternCore(pattern: string, normPath: string): boolean {
  const normPattern = normalizeDotPath(pattern);
  if (normPattern === normPath) return true;
  if (!normPattern.includes("*")) return false;
  const patSegs = normPattern.split(".");
  const pathSegs = normPath.split(".");
  if (patSegs.length !== pathSegs.length) return false;
  for (let i = 0; i < patSegs.length; i++) {
    const pat = patSegs[i];
    if (pat !== "*" && pat !== pathSegs[i]) return false;
  }
  return true;
}

export function bindEntityPolicyCore<TEntity extends EntityRecord>(
  name: string,
  config: EntityPolicyConfig<TEntity>,
  knownPaths?: readonly string[],
): CompiledEntityPolicy<TEntity> {
  if (!name || !config.key) {
    throw new CodecError("INVALID_POLICY", "Entity policy requires non-empty name and key field");
  }
  const keyField = normalizeDotPath(config.key);
  const base: Record<string, FieldClass> = { [keyField]: "key" };
  const withIdentity = registerClassList(base, config.identity, "identity");
  const withVolatile = registerClassList(withIdentity, config.volatile, "volatile");
  const withWritableVolatile = registerClassList(withVolatile, config.writableVolatile, "volatile");
  const withSecret = registerClassList(withWritableVolatile, config.secret, "secret");
  const fieldClasses = registerClassList(withSecret, config.noise, "noise");
  return {
    name,
    keyField,
    config,
    knownPaths: (knownPaths ?? []).map(normalizeDotPath),
    fieldClasses,
    writableVolatile: (config.writableVolatile ?? []).map(normalizeDotPath),
    keyedMaps: config.keyedMaps ?? {},
    isClosedSchema: knownPaths !== undefined,
    priorityRanks: config.priorityRanks ?? [],
  };
}

export function exportPolicyIrCore<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>): EntityPolicyIr {
  return {
    version: 1,
    name: policy.name,
    key: policy.keyField,
    identity: [...(policy.config.identity ?? [])],
    volatile: [...(policy.config.volatile ?? [])],
    writableVolatile: [...policy.writableVolatile],
    secret: [...(policy.config.secret ?? [])],
    noise: [...(policy.config.noise ?? [])],
    keyedMaps: { ...policy.keyedMaps },
    knownPaths: [...policy.knownPaths],
    isClosedSchema: policy.isClosedSchema,
    priorityRanks: [...policy.priorityRanks],
  };
}

export function importPolicyIrCore(ir: EntityPolicyIr): CompiledEntityPolicy<EntityRecord> {
  if (ir.version !== 1 || !ir.name || !ir.key) {
    throw new CodecError("INVALID_POLICY", "Invalid EntityPolicyIr header");
  }
  return bindEntityPolicyCore(
    ir.name,
    {
      key: ir.key,
      identity: ir.identity,
      volatile: ir.volatile,
      writableVolatile: ir.writableVolatile,
      secret: ir.secret,
      noise: ir.noise,
      keyedMaps: ir.keyedMaps,
      priorityRanks: ir.priorityRanks,
    },
    ir.isClosedSchema ? ir.knownPaths : undefined,
  );
}

export function classifyPathCore<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, path: string): FieldClass {
  const norm = normalizeDotPath(path);
  const exact = policy.fieldClasses[norm];
  if (exact !== undefined) return exact;
  const entries = Object.entries(policy.fieldClasses);
  for (const [pattern, fieldClass] of entries) {
    if (pattern.includes("*") && matchesFieldPatternCore(pattern, norm)) return fieldClass;
  }
  const segments = norm.split(".");
  for (let len = segments.length - 1; len >= 1; len--) {
    const ancestor = segments.slice(0, len).join(".");
    const parentClass = policy.fieldClasses[ancestor];
    if (parentClass !== undefined) return parentClass;
  }
  return "semantic";
}
