import {
  type AxisValidationFailure,
  assertSafeIdCore,
  normalizeDotPathCore,
  parseDurationMsCore,
  validateAxisRequestCore,
} from "./common.core";
import type { AxisFlags, TransportCapabilities } from "./transport.types";

export type { AxisValidationFailure };

export function normalizeDotPath(path: string, rejectArrayIndex?: boolean): string {
  return normalizeDotPathCore(path, rejectArrayIndex);
}

export function assertSafeId(value: string, label: string): string {
  return assertSafeIdCore(value, label);
}

export function parseDurationMs(raw: string): number | null {
  return parseDurationMsCore(raw);
}

export function validateAxisRequest(
  caps: TransportCapabilities,
  kind: "query" | "mutate" | null,
  sync: AxisFlags,
): AxisValidationFailure | null {
  return validateAxisRequestCore(caps, kind, sync);
}
