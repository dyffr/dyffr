import { type ViewSig, WIRE_PREFIX_CHARS } from "@dyffr/contracts";
import { formatToken } from "@dyffr/viewsig";

export function buildTokenStringCore(scope: string | null, state: string, cas: string, viewSig: ViewSig | null): string {
  return formatToken({
    scope: scope !== null ? scope.slice(0, WIRE_PREFIX_CHARS) : null,
    state: state.slice(0, WIRE_PREFIX_CHARS),
    cas,
    viewSig,
  });
}
