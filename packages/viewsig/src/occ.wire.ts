import { type CompiledEntityPolicy, type EntityRecord, type ViewSig, matchesDigestPrefix } from "@dyffr/contracts";
import { assertScopeCompatibleCore, assertVisibleCore } from "./occ.core";
import type { ScopeValidationInput, VisibilityCheckInput } from "./occ.types";
import { decodeFieldsTag } from "./token.wire";

export function assertScopeCompatible(input: ScopeValidationInput): Promise<void> {
  return assertScopeCompatibleCore(input, matchesDigestPrefix);
}

export function assertVisible<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  viewSig: ViewSig | null,
  input: VisibilityCheckInput,
): void {
  assertVisibleCore(policy, viewSig, input, decodeFieldsTag);
}
