import { UnimplementedError } from "../errors.types";
import type { EntityRecord } from "./crypto.types";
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

export function exportPolicyIr<TEntity extends EntityRecord>(_policy: CompiledEntityPolicy<TEntity>): EntityPolicyIr {
  throw new UnimplementedError("exportPolicyIr");
}

export function importPolicyIr(_ir: EntityPolicyIr): CompiledEntityPolicy<EntityRecord> {
  throw new UnimplementedError("importPolicyIr");
}

export function classifyPath<TEntity extends EntityRecord>(_policy: CompiledEntityPolicy<TEntity>, _path: string): FieldClass {
  throw new UnimplementedError("classifyPath");
}
