import {
  decodeFieldsTagCore,
  encodeFieldsTagCore,
  formatTokenCore,
  formatViewSigCore,
  parseTokenCore,
  parseViewSigCore,
} from "./token.core";
import type { FieldsRegistry, ParsedToken, ViewSig } from "./token.types";

export function parseToken(tokenStr: string): ParsedToken {
  return parseTokenCore(tokenStr);
}

export function formatToken(token: ParsedToken): string {
  return formatTokenCore(token);
}

export function parseViewSig(raw: string): ViewSig {
  return parseViewSigCore(raw);
}

export function formatViewSig(viewSig: ViewSig): string {
  return formatViewSigCore(viewSig);
}

export function encodeFieldsTag(knownPaths: readonly string[], selectedFields: readonly string[], closedSchema: boolean): string {
  return encodeFieldsTagCore(knownPaths, selectedFields, closedSchema);
}

export function decodeFieldsTag(knownPaths: readonly string[], fieldsTag: string, registry?: FieldsRegistry): readonly string[] | null {
  return decodeFieldsTagCore(knownPaths, fieldsTag, registry);
}
