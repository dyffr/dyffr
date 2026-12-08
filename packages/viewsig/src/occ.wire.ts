import type { CompiledEntityPolicy, EntityRecord, ViewSig } from "@dyffr/contracts";
import { assertScopeCompatibleCore, assertVisibleCore } from "./occ.core";
import type { ScopeValidationInput, VisibilityCheckInput } from "./occ.types";

export function assertScopeCompatible(input: ScopeValidationInput): Promise<void> {
  return assertScopeCompatibleCore(input);
}

export function assertVisible<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  viewSig: ViewSig | null,
  input: VisibilityCheckInput,
): void {
  assertVisibleCore(policy, viewSig, input);
}
