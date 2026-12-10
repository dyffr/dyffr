import type { CompiledEntityPolicy, EntityPolicyConfig, EntityPolicyIr, EntityRecord, FieldClass } from "@dyffr/contracts";
import {
  bindEntityPolicyCore,
  classifyPathCore,
  exportPolicyIrCore,
  importPolicyIrCore,
  matchesFieldPatternCore,
  pathTouchesVolatileCore,
} from "./policy.core";

export function bindEntityPolicy<TEntity extends EntityRecord>(
  name: string,
  config: EntityPolicyConfig<TEntity>,
  knownPaths?: readonly string[],
): CompiledEntityPolicy<TEntity> {
  return bindEntityPolicyCore(name, config, knownPaths);
}

export function exportPolicyIr<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>): EntityPolicyIr {
  return exportPolicyIrCore(policy);
}

export function importPolicyIr(ir: EntityPolicyIr): CompiledEntityPolicy<EntityRecord> {
  return importPolicyIrCore(ir);
}

export function classifyPath<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, path: string): FieldClass {
  return classifyPathCore(policy, path);
}

export function matchesFieldPattern(pattern: string, normPath: string): boolean {
  return matchesFieldPatternCore(pattern, normPath);
}

export function pathTouchesVolatile<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, path: string): boolean {
  return pathTouchesVolatileCore(policy, path);
}
