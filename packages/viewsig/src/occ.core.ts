import { type CompiledEntityPolicy, type EntityRecord, UnimplementedError, type ViewSig } from "@dyffr/contracts";
import type { ScopeValidationInput, VisibilityCheckInput } from "./occ.types";

export function assertScopeCompatibleCore(_input: ScopeValidationInput): Promise<void> {
  throw new UnimplementedError("assertScopeCompatible");
}

export function assertVisibleCore<TEntity extends EntityRecord>(
  _policy: CompiledEntityPolicy<TEntity>,
  _viewSig: ViewSig | null,
  _input: VisibilityCheckInput,
): void {
  throw new UnimplementedError("assertVisible");
}
