import { type TransportInvocationResult, type TransportProgressEvent, UnimplementedError } from "@dyffr/viewsig";
import type { McpLogNotification, McpProgressNotification, McpResourceUpdatedNotification, McpToolCallResult } from "./mcp.types";

export function mapOutcomeToMcp(_result: TransportInvocationResult): McpToolCallResult {
  throw new UnimplementedError("mapOutcomeToMcp");
}

export function formatProgressNotification(_progressToken: string | number, _event: TransportProgressEvent): McpProgressNotification {
  throw new UnimplementedError("formatProgressNotification");
}

export function formatLogNotification(_level: "debug" | "info" | "warning" | "error", _data: string, _logger?: string): McpLogNotification {
  throw new UnimplementedError("formatLogNotification");
}

export function formatResourceUpdatedNotification(_uri: string): McpResourceUpdatedNotification {
  throw new UnimplementedError("formatResourceUpdatedNotification");
}
