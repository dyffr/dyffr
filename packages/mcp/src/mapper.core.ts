import { type TransportInvocationResult, type TransportProgressEvent, UnimplementedError } from "@dyffr/contracts";
import type { McpLogNotification, McpProgressNotification, McpResourceUpdatedNotification, McpToolCallResult } from "./mcp.types";

export function mapOutcomeToMcpCore(_result: TransportInvocationResult): McpToolCallResult {
  throw new UnimplementedError("mapOutcomeToMcp");
}

export function formatProgressNotificationCore(_progressToken: string | number, _event: TransportProgressEvent): McpProgressNotification {
  throw new UnimplementedError("formatProgressNotification");
}

export function formatLogNotificationCore(
  _level: "debug" | "info" | "warning" | "error",
  _data: string,
  _logger?: string,
): McpLogNotification {
  throw new UnimplementedError("formatLogNotification");
}

export function formatResourceUpdatedNotificationCore(_uri: string): McpResourceUpdatedNotification {
  throw new UnimplementedError("formatResourceUpdatedNotification");
}
