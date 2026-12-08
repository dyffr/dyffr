import { UnimplementedError } from "../errors.types";
import type { FieldsRegistry, ParsedToken, ViewSig } from "./token.types";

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
