import { UnimplementedError } from "../errors";
import type { EntityRecord } from "./crypto";

export type FieldClass = "key" | "identity" | "semantic" | "volatile" | "secret" | "noise";

export interface EntityPolicyConfig<TEntity extends EntityRecord = EntityRecord> {
  readonly key: Extract<keyof TEntity, string> | string;
  readonly identity?: readonly string[] | undefined;
  readonly volatile?: readonly string[] | undefined;
  readonly secret?: readonly string[] | undefined;
  readonly noise?: readonly string[] | undefined;
  readonly keyedMaps?: Readonly<Record<string, string>> | undefined;
}

export interface CompiledEntityPolicy<TEntity extends EntityRecord = EntityRecord> {
  readonly name: string;
  readonly keyField: string;
  readonly config: EntityPolicyConfig<TEntity>;
  readonly knownPaths: readonly string[];
  readonly fieldClasses: Readonly<Record<string, FieldClass>>;
  readonly keyedMaps: Readonly<Record<string, string>>;
  readonly isClosedSchema: boolean;
}

export function bindEntityPolicy<TEntity extends EntityRecord>(
  name: string,
  config: EntityPolicyConfig<TEntity>,
  knownPaths?: readonly string[],
): CompiledEntityPolicy<TEntity> {
  return {
    name,
    keyField: config.key,
    config,
    knownPaths: knownPaths ?? [],
    fieldClasses: { [config.key]: "key" },
    keyedMaps: config.keyedMaps ?? {},
    isClosedSchema: knownPaths !== undefined,
  };
}

export function classifyPath<TEntity extends EntityRecord>(_policy: CompiledEntityPolicy<TEntity>, _path: string): FieldClass {
  throw new UnimplementedError("classifyPath");
}
