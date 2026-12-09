import { DyffrDomainError, type DyffrErrorOptions } from "@dyffr/contracts";

export type CodecErrorCode =
  | "INVALID_CBOR"
  | "INVALID_NUMBER"
  | "INVALID_ENTITY_KEY"
  | "INVALID_POLICY"
  | "STALE_BASELINE"
  | "UNAUTHENTICATED";

export class CodecError extends DyffrDomainError {
  public override readonly code: CodecErrorCode;

  public constructor(code: CodecErrorCode, message: string, options?: DyffrErrorOptions) {
    super("CodecError", code, message, options);
    this.code = code;
  }
}
