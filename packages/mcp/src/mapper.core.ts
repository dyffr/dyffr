import type { TransportInvocationResult, TransportProgressEvent } from "@dyffr/contracts";
import type { McpLogNotification, McpProgressNotification, McpResourceUpdatedNotification, McpToolCallResult } from "./mcp.types";

export function mapOutcomeToMcpCore(result: TransportInvocationResult): McpToolCallResult {
  if (result.outcome === "OK") {
    return { isError: false, content: [{ type: "text", text: result.frame?.text ?? "" }] };
  }
  if (result.outcome === "CONFLICT" || result.outcome === "GATE_TIMEOUT") {
    const text = result.frame?.text ?? JSON.stringify(result.error ?? { code: result.outcome });
    return {
      isError: true,
      _meta: { outcome: result.outcome, retryable: result.error?.retryable ?? true, trace_id: result.error?.trace_id },
      content: [{ type: "text", text }],
    };
  }
  return {
    isError: true,
    _meta: { outcome: result.outcome, retryable: result.error?.retryable ?? false, trace_id: result.error?.trace_id },
    content: [{ type: "text", text: JSON.stringify(result.error ?? { code: result.outcome }) }],
  };
}

export function formatProgressNotificationCore(progressToken: string | number, event: TransportProgressEvent): McpProgressNotification {
  return {
    method: "notifications/progress",
    params: { progressToken, progress: event.progress, total: event.total, message: event.message },
  };
}

export function formatLogNotificationCore(
  level: "debug" | "info" | "warning" | "error",
  data: string,
  logger?: string,
): McpLogNotification {
  return { method: "notifications/message", params: { level, logger, data } };
}

export function formatResourceUpdatedNotificationCore(uri: string): McpResourceUpdatedNotification {
  return { method: "notifications/resources/updated", params: { uri } };
}
