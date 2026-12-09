export class UnimplementedError extends Error {
  public override readonly name: string;
  public readonly operation: string;

  public constructor(operation: string) {
    super(`Unimplemented scaffold operation: ${operation}`);
    this.name = "UnimplementedError";
    this.operation = operation;
  }
}

export interface DyffrErrorDetails {
  readonly retryAfterMs?: number | undefined;
  readonly hint?: string | undefined;
  readonly expected?: string | undefined;
  readonly actual?: string | undefined;
  readonly opId?: string | undefined;
}

export interface DyffrErrorOptions {
  readonly retryable?: boolean | undefined;
  readonly details?: DyffrErrorDetails | undefined;
}

export class DyffrDomainError extends Error {
  public override readonly name: string;
  public readonly code: string;
  public readonly retryable: boolean;
  public readonly details: DyffrErrorDetails;

  public constructor(name: string, code: string, message: string, options?: DyffrErrorOptions) {
    super(message);
    this.name = name;
    this.code = code;
    this.retryable = options?.retryable ?? false;
    this.details = options?.details ?? {};
  }
}

export type ViewSigErrorCode =
  | "INVALID_TOKEN"
  | "INVALID_VIEWSIG"
  | "SCOPE_MISMATCH"
  | "CAS_CONFLICT"
  | "HIDDEN_TARGET"
  | "FIELD_MASKED"
  | "UNKNOWN_FIELDS_DIGEST";

export class ViewSigError extends DyffrDomainError {
  public override readonly code: ViewSigErrorCode;

  public constructor(code: ViewSigErrorCode, message?: string, options?: DyffrErrorOptions) {
    super("ViewSigError", code, message ?? code, {
      retryable: options?.retryable ?? code === "CAS_CONFLICT",
      details: options?.details,
    });
    this.code = code;
  }
}
