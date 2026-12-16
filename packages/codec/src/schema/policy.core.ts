import {
  type CompiledEntityPolicy,
  type EntityPolicyConfig,
  type EntityPolicyIr,
  type EntityRecord,
  type FieldClass,
  PROTOCOL_VERSION,
  type PriorityRankRule,
  normalizeDotPath,
} from "@dyffr/contracts";
import { CodecError } from "../errors.types";

const IR_ALLOWED_KEYS: readonly string[] = [
  "version",
  "name",
  "key",
  "identity",
  "volatile",
  "writableVolatile",
  "secret",
  "noise",
  "keyedMaps",
  "knownPaths",
  "isClosedSchema",
  "priorityRanks",
];

function registerClassList(
  target: Readonly<Record<string, FieldClass>>,
  paths: readonly string[] | undefined,
  fieldClass: FieldClass,
): Record<string, FieldClass> {
  const additions: Record<string, FieldClass> = {};
  for (const rawPath of paths ?? []) {
    const path = normalizeDotPath(rawPath, true);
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
  const keyField = normalizeDotPath(config.key, true);
  const effectiveKnown = knownPaths ?? config.knownPaths;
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
    knownPaths: (effectiveKnown ?? []).map((p) => normalizeDotPath(p, true)),
    fieldClasses,
    writableVolatile: (config.writableVolatile ?? []).map((p) => normalizeDotPath(p, true)),
    keyedMaps: config.keyedMaps ?? {},
    isClosedSchema: effectiveKnown !== undefined,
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

function isStringList(value: readonly string[]): boolean {
  return value.every((x) => typeof x === "string");
}

function isPriorityRankRuleValid(rule: PriorityRankRule): boolean {
  return (
    typeof rule === "object" &&
    rule !== null &&
    typeof rule.path === "string" &&
    rule.path.length > 0 &&
    typeof rule.map === "object" &&
    rule.map !== null &&
    Object.values(rule.map).every((v) => typeof v === "number")
  );
}

function allRulesValid(rules: readonly PriorityRankRule[]): boolean {
  return rules.every(isPriorityRankRuleValid);
}

function assertValidIrArraysAndRanks(ir: EntityPolicyIr): void {
  const lists = [ir.identity, ir.volatile, ir.writableVolatile, ir.secret, ir.noise, ir.knownPaths];
  if (!lists.every(isStringList)) {
    throw new CodecError("INVALID_POLICY", "Invalid EntityPolicyIr field lists");
  }
  if (typeof ir.isClosedSchema !== "boolean" || typeof ir.keyedMaps !== "object" || ir.keyedMaps === null) {
    throw new CodecError("INVALID_POLICY", "Invalid EntityPolicyIr metadata");
  }
  if (Object.values(ir.keyedMaps).some((v) => typeof v !== "string")) {
    throw new CodecError("INVALID_POLICY", "Invalid EntityPolicyIr keyedMaps");
  }
  if (!allRulesValid(ir.priorityRanks)) {
    throw new CodecError("INVALID_POLICY", "Invalid priorityRank rule in EntityPolicyIr");
  }
}

export function importPolicyIrCore(ir: EntityPolicyIr): CompiledEntityPolicy<EntityRecord> {
  if (ir.version !== PROTOCOL_VERSION || !ir.name || !ir.key || Object.keys(ir).some((k) => !IR_ALLOWED_KEYS.includes(k))) {
    throw new CodecError("INVALID_POLICY", "Invalid EntityPolicyIr header");
  }
  assertValidIrArraysAndRanks(ir);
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

export function pathTouchesVolatileCore<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, path: string): boolean {
  if (classifyPathCore(policy, path) === "volatile") return true;
  const norm = normalizeDotPath(path);
  const prefix = `${norm}.`;
  const pathSegs = norm.split(".");
  for (const [pattern, fieldClass] of Object.entries(policy.fieldClasses)) {
    if (fieldClass !== "volatile") continue;
    if (pattern.startsWith(prefix)) return true;
    if (pattern.includes("*")) {
      const patSegs = pattern.split(".");
      if (patSegs.length > pathSegs.length && pathSegs.every((seg, i) => patSegs[i] === "*" || patSegs[i] === seg)) return true;
    }
  }
  return false;
}
