import { UnimplementedError } from "../errors.types";
import type { EntityRecord } from "./crypto.types";
import type { CompiledEntityPolicy, EntityPolicyIr, FieldClass } from "./policy.types";

export function exportPolicyIrCore<TEntity extends EntityRecord>(_policy: CompiledEntityPolicy<TEntity>): EntityPolicyIr {
  throw new UnimplementedError("exportPolicyIr");
}

export function importPolicyIrCore(_ir: EntityPolicyIr): CompiledEntityPolicy<EntityRecord> {
  throw new UnimplementedError("importPolicyIr");
}

export function classifyPathCore<TEntity extends EntityRecord>(_policy: CompiledEntityPolicy<TEntity>, _path: string): FieldClass {
  throw new UnimplementedError("classifyPath");
}
