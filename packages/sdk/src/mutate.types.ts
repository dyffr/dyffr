import type { FramePayload, TransportInvocationResult } from "@dyffr/contracts";

export function conflictResult(
  code: string,
  traceId: string,
  hint?: string,
  frame?: FramePayload,
  expected?: string,
  actual?: string,
): TransportInvocationResult {
  return { outcome: "CONFLICT", exitCode: 4, frame, error: { code, retryable: true, trace_id: traceId, hint, expected, actual } };
}

export function hasNotModified(res: { readonly notModified: true } | object): res is { readonly notModified: true } {
  return "notModified" in res && res.notModified === true;
}
