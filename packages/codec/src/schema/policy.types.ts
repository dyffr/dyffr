import type { EntityRecord, PriorityRankRule } from "../common.types";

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
