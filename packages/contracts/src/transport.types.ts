import type { EntityRecord, JsonObject, ProtocolVersion } from "./common.types";
import type { FramePayload } from "./frame.types";
import type { JsonSchemaObject } from "./schema.types";

export interface TransportCapabilities {
  readonly baseline: boolean;
  readonly merkle: boolean;
  readonly wal: boolean;
  readonly gate: boolean;
}

export type TransportOutcome = "OK" | "ERROR" | "CONFLICT" | "GATE_TIMEOUT" | "AMBIGUOUS_COMMIT";

export type MutateOutcome =
  | { readonly kind: "committed"; readonly cas: string; readonly entities?: readonly EntityRecord[] | undefined }
  | { readonly kind: "cas_conflict"; readonly actualCas?: string | undefined; readonly entities?: readonly EntityRecord[] | undefined }
  | { readonly kind: "rejected"; readonly code: string; readonly message: string; readonly retryable: boolean }
  | { readonly kind: "ambiguous"; readonly message: string };

export type ExitCode = 0 | 1 | 4 | 5 | 6;

export const OUTCOME_TO_EXIT_CODE: Readonly<Record<TransportOutcome, ExitCode>> = {
  OK: 0,
  ERROR: 1,
  CONFLICT: 4,
  GATE_TIMEOUT: 5,
  AMBIGUOUS_COMMIT: 6,
};

export interface AxisFlags {
  readonly since?: string | undefined;
  readonly have?: string | undefined;
  readonly repair?: string | undefined;
  readonly fields?: readonly string[] | undefined;
  readonly budget?: number | undefined;
  readonly after?: string | undefined;
  readonly format?: "compact" | "json" | "human" | undefined;
  readonly ifState?: string | undefined;
  readonly opId?: string | undefined;
  readonly plan?: boolean | undefined;
  readonly allowRacyCas?: boolean | undefined;
  readonly until?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly progressFd?: number | undefined;
}

export interface TransportErrorPayload {
  readonly code: string;
  readonly retryable: boolean;
  readonly retry_after_ms?: number | undefined;
  readonly trace_id: string;
  readonly hint?: string | undefined;
  readonly expected?: string | undefined;
  readonly actual?: string | undefined;
  readonly op_id?: string | undefined;
}

export interface TransportProgressEvent {
  readonly progress: number;
  readonly total?: number | undefined;
  readonly message: string;
}

export interface TransportCommandSpec {
  readonly name: string;
  readonly kind: "query" | "mutate";
  readonly description?: string | undefined;
  readonly inputSchema: JsonSchemaObject;
  readonly requireOpId: boolean;
  readonly argKeys: readonly string[];
}

export interface TransportInvocationInput {
  readonly command: string;
  readonly args: JsonObject;
  readonly sync: AxisFlags;
  readonly traceId: string;
  readonly authHeader?: string | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
}

export interface TransportInvocationResult {
  readonly outcome: TransportOutcome;
  readonly exitCode: ExitCode;
  readonly frame?: FramePayload | undefined;
  readonly renderEntities?: readonly JsonObject[] | undefined;
  readonly error?: TransportErrorPayload | undefined;
}

export interface TransportApp {
  readonly name: string;
  readonly version: ProtocolVersion;
  readonly capabilities: TransportCapabilities;
  readonly commands: readonly TransportCommandSpec[];
  readonly invoke: (
    input: TransportInvocationInput,
    onProgress?: (event: TransportProgressEvent) => void,
  ) => Promise<TransportInvocationResult>;
}
