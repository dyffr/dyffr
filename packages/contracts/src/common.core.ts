import { DyffrDomainError } from "./errors.types";
import type { AxisFlags, TransportCapabilities } from "./transport.types";

const DURATION_RE = /^([0-9]+)(ms|s|m)?$/;
const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const ARRAY_INDEX_SEG_RE = /^[0-9]+$/;

export interface AxisValidationFailure {
  readonly code: string;
  readonly message: string;
}

export function normalizeDotPathCore(path: string, rejectArrayIndex = false): string {
  const stripped = path.startsWith("/") ? path.slice(1) : path;
  const normalized = stripped.replaceAll("/", ".");
  if (rejectArrayIndex && normalized.split(".").some((seg) => ARRAY_INDEX_SEG_RE.test(seg))) {
    throw new DyffrDomainError("CodecError", "INVALID_POLICY", `Array index path "${path}" is forbidden`);
  }
  return normalized;
}

export function assertSafeIdCore(value: string, label: string): string {
  if (!SAFE_SEGMENT_RE.test(value) || value === "." || value === "..") {
    throw new DyffrDomainError("StoreError", "IO_ERROR", `Unsafe ${label} path component "${value}"`);
  }
  return value;
}

export function parseDurationMsCore(raw: string): number | null {
  const match = DURATION_RE.exec(raw);
  if (match === null) return null;
  const num = Number(match[1]);
  const unit = match[2] ?? "ms";
  if (unit === "s") return num * 1000;
  if (unit === "m") return num * 60_000;
  return num;
}

function capabilityViolation(caps: TransportCapabilities, sync: AxisFlags): AxisValidationFailure | null {
  if (!caps.baseline && sync.since !== undefined) return { code: "CAPABILITY_DISABLED", message: "--since disabled" };
  if (!caps.merkle && (sync.have !== undefined || sync.repair !== undefined)) {
    return { code: "CAPABILITY_DISABLED", message: "--have/--repair disabled" };
  }
  if (!caps.wal && sync.opId !== undefined) return { code: "CAPABILITY_DISABLED", message: "--op-id disabled" };
  if (!caps.gate && (sync.until !== undefined || sync.timeoutMs !== undefined || sync.progressFd !== undefined)) {
    return { code: "CAPABILITY_DISABLED", message: "gate flags disabled" };
  }
  return null;
}

function hasIntentOrGateFlags(sync: AxisFlags): boolean {
  return (
    sync.ifState !== undefined ||
    sync.opId !== undefined ||
    sync.plan === true ||
    sync.allowRacyCas === true ||
    sync.until !== undefined ||
    sync.timeoutMs !== undefined ||
    sync.progressFd !== undefined
  );
}

function hasBaselineFlags(sync: AxisFlags): boolean {
  return sync.since !== undefined || sync.have !== undefined || sync.repair !== undefined;
}

export function validateAxisRequestCore(
  caps: TransportCapabilities,
  kind: "query" | "mutate" | null,
  sync: AxisFlags,
): AxisValidationFailure | null {
  const capErr = capabilityViolation(caps, sync);
  if (capErr !== null) return capErr;
  if (kind === "query" && hasIntentOrGateFlags(sync)) {
    return { code: "AXIS_VIOLATION", message: "Intent/gate flags invalid on query command" };
  }
  if (kind === "mutate" && hasBaselineFlags(sync)) {
    return { code: "AXIS_VIOLATION", message: "Baseline flags invalid on mutate command" };
  }
  return null;
}
