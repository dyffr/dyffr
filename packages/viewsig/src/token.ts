import { DyffrDomainError, UnimplementedError } from "@dyffr/codec";

export type ViewSigErrorCode =
  | "INVALID_TOKEN"
  | "INVALID_VIEWSIG"
  | "SCOPE_MISMATCH"
  | "CAS_CONFLICT"
  | "HIDDEN_TARGET"
  | "FIELD_MASKED"
  | "UNKNOWN_FIELDS_DIGEST";

export class ViewSigError extends DyffrDomainError<ViewSigErrorCode> {
  public readonly hint?: string | undefined;
  public readonly expected?: string | undefined;
  public readonly actual?: string | undefined;

  public constructor(
    code: ViewSigErrorCode,
    options?: {
      readonly message?: string | undefined;
      readonly retryable?: boolean | undefined;
      readonly hint?: string | undefined;
      readonly expected?: string | undefined;
      readonly actual?: string | undefined;
    },
  ) {
    super("ViewSigError", code, options?.message ?? code, options?.retryable ?? code === "CAS_CONFLICT");
    this.hint = options?.hint;
    this.expected = options?.expected;
    this.actual = options?.actual;
  }
}

export interface ViewSig {
  readonly fieldsTag?: string | undefined;
  readonly afterKey?: string | undefined;
  readonly cutKey?: string | undefined;
  readonly hop: number;
}

export interface ParsedToken {
  readonly scope: string | null;
  readonly state: string;
  readonly cas: string;
  readonly viewSig: ViewSig | null;
}

export interface FieldsRegistry {
  resolve(fieldsDigest4: string): readonly string[] | null;
  register(fields: readonly string[]): string;
}

export function parseToken(_tokenStr: string): ParsedToken {
  throw new UnimplementedError("parseToken");
}

export function formatToken(_token: ParsedToken): string {
  throw new UnimplementedError("formatToken");
}

export function parseViewSig(_raw: string): ViewSig {
  throw new UnimplementedError("parseViewSig");
}

export function formatViewSig(_viewSig: ViewSig): string {
  throw new UnimplementedError("formatViewSig");
}

export function encodeFieldsTag(_knownPaths: readonly string[], _selectedFields: readonly string[], _closedSchema: boolean): string {
  throw new UnimplementedError("encodeFieldsTag");
}

export function decodeFieldsTag(_knownPaths: readonly string[], _fieldsTag: string, _registry?: FieldsRegistry): readonly string[] | null {
  throw new UnimplementedError("decodeFieldsTag");
}
