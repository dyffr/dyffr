export class UnimplementedError extends Error {
  public readonly operation: string;

  public constructor(operation: string) {
    super(`Unimplemented scaffold operation: ${operation}`);
    this.name = "UnimplementedError";
    this.operation = operation;
  }
}

export type CodecErrorCode =
  | "INVALID_CBOR"
  | "INVALID_NUMBER"
  | "INVALID_ENTITY_KEY"
  | "INVALID_POLICY"
  | "HIDDEN_TARGET"
  | "FIELD_MASKED"
  | "SCOPE_MISMATCH"
  | "CAS_CONFLICT"
  | "STALE_BASELINE"
  | "UNAUTHENTICATED";

export class DyffrDomainError<TCode extends string> extends Error {
  public readonly code: TCode;
  public readonly retryable: boolean;

  public constructor(name: string, code: TCode, message: string, retryable = false) {
    super(message);
    this.name = name;
    this.code = code;
    this.retryable = retryable;
  }
}

export class CodecError extends DyffrDomainError<CodecErrorCode> {
  public constructor(code: CodecErrorCode, message: string, retryable = false) {
    super("CodecError", code, message, retryable);
  }
}
