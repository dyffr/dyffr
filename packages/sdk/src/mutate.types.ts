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
