export type CelTokenKind = "num" | "str" | "ident" | "op" | "punct" | "eof";

export interface CelToken {
  readonly kind: CelTokenKind;
  readonly value: string;
}
