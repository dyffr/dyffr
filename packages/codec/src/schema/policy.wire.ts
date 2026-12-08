import type { EntityRecord } from "./crypto.types";
import { classifyPathCore, exportPolicyIrCore, importPolicyIrCore } from "./policy.core";
import type { CompiledEntityPolicy, EntityPolicyConfig, EntityPolicyIr, FieldClass } from "./policy.types";

export function bindEntityPolicy<TEntity extends EntityRecord>(
  name: string,
  config: EntityPolicyConfig<TEntity>,
  knownPaths?: readonly string[],
): CompiledEntityPolicy<TEntity> {
  const fieldClasses: Record<string, FieldClass> = { [config.key]: "key" };
  const classLists: readonly (readonly [readonly string[] | undefined, FieldClass])[] = [
    [config.identity, "identity"],
    [config.volatile, "volatile"],
    [config.writableVolatile, "volatile"],
    [config.secret, "secret"],
    [config.noise, "noise"],
  ];
  for (const [paths, fieldClass] of classLists) {
    for (const path of paths ?? []) fieldClasses[path] = fieldClass;
  }
  return {
    name,
    keyField: config.key,
    config,
    knownPaths: knownPaths ?? [],
    fieldClasses,
    writableVolatile: config.writableVolatile ?? [],
    keyedMaps: config.keyedMaps ?? {},
    isClosedSchema: knownPaths !== undefined,
    priorityRanks: config.priorityRanks ?? [],
  };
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
