import { type TransportInvocationResult, type TransportOutcome, type TransportProgressEvent, UnimplementedError } from "@dyffr/viewsig";

export interface McpTextContent {
  readonly type: "text";
  readonly text: string;
}

export interface McpToolCallMeta {
  readonly outcome?: TransportOutcome | undefined;
  readonly retryable?: boolean | undefined;
  readonly trace_id?: string | undefined;
}

export interface McpToolCallResult {
  readonly isError: boolean;
  readonly content: readonly McpTextContent[];
  readonly _meta?: McpToolCallMeta | undefined;
}

export interface McpProgressNotification {
  readonly method: "notifications/progress";
  readonly params: {
    readonly progressToken: string | number;
    readonly progress: number;
    readonly total?: number | undefined;
    readonly message: string;
  };
}

export function mapOutcomeToMcp(_result: TransportInvocationResult): McpToolCallResult {
  throw new UnimplementedError("mapOutcomeToMcp");
}

export function formatProgressNotification(_progressToken: string | number, _event: TransportProgressEvent): McpProgressNotification {
  throw new UnimplementedError("formatProgressNotification");
}
