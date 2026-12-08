import { UnimplementedError } from "../errors";
import type { EntityRecord, PriorityRankRule } from "./crypto";

export type FieldClass = "key" | "identity" | "semantic" | "volatile" | "secret" | "noise";

export interface EntityPolicyConfig<TEntity extends EntityRecord = EntityRecord> {
  readonly key: Extract<keyof TEntity, string> | string;
  readonly identity?: readonly string[] | undefined;
  readonly volatile?: readonly string[] | undefined;
  readonly writableVolatile?: readonly string[] | undefined;
  readonly secret?: readonly string[] | undefined;
  readonly noise?: readonly string[] | undefined;
  readonly keyedMaps?: Readonly<Record<string, string>> | undefined;
  readonly priorityRanks?: readonly PriorityRankRule[] | undefined;
}

export interface CompiledEntityPolicy<TEntity extends EntityRecord = EntityRecord> {
  readonly name: string;
  readonly keyField: string;
  readonly config: EntityPolicyConfig<TEntity>;
  readonly knownPaths: readonly string[];
  readonly fieldClasses: Readonly<Record<string, FieldClass>>;
  readonly writableVolatile: readonly string[];
  readonly keyedMaps: Readonly<Record<string, string>>;
  readonly isClosedSchema: boolean;
  readonly priorityRanks: readonly PriorityRankRule[];
}

export interface EntityPolicyIr {
  readonly version: 1;
  readonly name: string;
  readonly key: string;
  readonly identity: readonly string[];
  readonly volatile: readonly string[];
  readonly writableVolatile: readonly string[];
  readonly secret: readonly string[];
  readonly noise: readonly string[];
  readonly keyedMaps: Readonly<Record<string, string>>;
  readonly knownPaths: readonly string[];
  readonly isClosedSchema: boolean;
  readonly priorityRanks: readonly PriorityRankRule[];
}

function assignFieldClass(target: Record<string, FieldClass>, paths: readonly string[] | undefined, fieldClass: FieldClass): void {
  if (!paths) return;
  for (const path of paths) target[path] = fieldClass;
}

export function bindEntityPolicy<TEntity extends EntityRecord>(
  name: string,
  config: EntityPolicyConfig<TEntity>,
  knownPaths?: readonly string[],
): CompiledEntityPolicy<TEntity> {
  const fieldClasses: Record<string, FieldClass> = { [config.key]: "key" };
  assignFieldClass(fieldClasses, config.identity, "identity");
  assignFieldClass(fieldClasses, config.volatile, "volatile");
  assignFieldClass(fieldClasses, config.writableVolatile, "volatile");
  assignFieldClass(fieldClasses, config.secret, "secret");
  assignFieldClass(fieldClasses, config.noise, "noise");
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
