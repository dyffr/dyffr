import { type CompiledEntityPolicy, type EntityRecord, UnimplementedError, type ViewSig } from "@dyffr/codec";
import type { ScopeValidationInput, VisibilityCheckInput } from "./occ.types";

export function assertScopeCompatible(_input: ScopeValidationInput): Promise<void> {
  throw new UnimplementedError("assertScopeCompatible");
}

export function assertVisible<TEntity extends EntityRecord>(
  _policy: CompiledEntityPolicy<TEntity>,
  _viewSig: ViewSig | null,
  _input: VisibilityCheckInput,
): void {
  throw new UnimplementedError("assertVisible");
}
