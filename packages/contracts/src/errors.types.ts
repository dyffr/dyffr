export class UnimplementedError {
  public readonly name: string;
  public readonly message: string;
  public readonly operation: string;

  public constructor(operation: string) {
    this.name = "UnimplementedError";
    this.message = `Unimplemented scaffold operation: ${operation}`;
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

export class DyffrDomainError {
  public readonly name: string;
  public readonly code: string;
  public readonly message: string;
  public readonly retryable: boolean;
  public readonly details: DyffrErrorDetails;

  public constructor(name: string, code: string, message: string, options?: DyffrErrorOptions) {
    this.name = name;
    this.code = code;
    this.message = message;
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
