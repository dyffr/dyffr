import type { EntityRecord } from "../common.types";
import { CodecError, UnimplementedError } from "../errors.types";
import type { CompiledEntityPolicy, EntityPolicyConfig, EntityPolicyIr, FieldClass } from "./policy.types";

export function bindEntityPolicyCore<TEntity extends EntityRecord>(
  name: string,
  config: EntityPolicyConfig<TEntity>,
  knownPaths?: readonly string[],
): CompiledEntityPolicy<TEntity> {
  if (!name || !config.key) {
    throw new CodecError("INVALID_POLICY", "Entity policy requires non-empty name and key field");
  }
  const fieldClasses: Record<string, FieldClass> = { [config.key]: "key" };
  const classLists: readonly (readonly [readonly string[] | undefined, FieldClass])[] = [
    [config.identity, "identity"],
    [config.volatile, "volatile"],
    [config.writableVolatile, "volatile"],
    [config.secret, "secret"],
    [config.noise, "noise"],
  ];
  for (const [paths, fieldClass] of classLists) {
    for (const path of paths ?? []) {
      const existing = fieldClasses[path];
      if (existing && existing !== fieldClass) {
        throw new CodecError("INVALID_POLICY", `Conflicting field classifications for path "${path}": ${existing} vs ${fieldClass}`);
      }
      fieldClasses[path] = fieldClass;
    }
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

export function exportPolicyIrCore<TEntity extends EntityRecord>(_policy: CompiledEntityPolicy<TEntity>): EntityPolicyIr {
  throw new UnimplementedError("exportPolicyIr");
}

export function importPolicyIrCore(_ir: EntityPolicyIr): CompiledEntityPolicy<EntityRecord> {
  throw new UnimplementedError("importPolicyIr");
}

export function classifyPathCore<TEntity extends EntityRecord>(_policy: CompiledEntityPolicy<TEntity>, _path: string): FieldClass {
  throw new UnimplementedError("classifyPath");
}
