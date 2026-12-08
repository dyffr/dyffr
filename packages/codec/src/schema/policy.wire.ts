import type { EntityRecord } from "../common.types";
import { bindEntityPolicyCore, classifyPathCore, exportPolicyIrCore, importPolicyIrCore } from "./policy.core";
import type { CompiledEntityPolicy, EntityPolicyConfig, EntityPolicyIr, FieldClass } from "./policy.types";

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
