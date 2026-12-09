import type { Blake3Hasher, FieldsLookup, ParsedToken, ViewSig } from "@dyffr/contracts";
import {
  decodeFieldsTagCore,
  encodeFieldsTagCore,
  formatTokenCore,
  formatViewSigCore,
  matchesDigestPrefixCore,
  parseTokenCore,
  parseViewSigCore,
  percentDecodeTokenPartCore,
  percentEncodeTokenPartCore,
  resolveDigestPrefixCore,
} from "./token.core";
import type { DigestPrefixMatch } from "./token.types";

export function percentEncodeTokenPart(value: string): string {
  return percentEncodeTokenPartCore(value);
}

export function percentDecodeTokenPart(value: string): string {
  return percentDecodeTokenPartCore(value);
}

export function matchesDigestPrefix(fullOrPrefix: string, candidate: string): boolean {
  return matchesDigestPrefixCore(fullOrPrefix, candidate);
}

export function resolveDigestPrefix(candidates: readonly string[], fullOrPrefix: string): DigestPrefixMatch {
  return resolveDigestPrefixCore(candidates, fullOrPrefix);
}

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

export function encodeFieldsTag(
  knownPaths: readonly string[],
  selectedFields: readonly string[],
  closedSchema: boolean,
  hasher?: Blake3Hasher,
): string {
  return encodeFieldsTagCore(knownPaths, selectedFields, closedSchema, hasher);
}

export function decodeFieldsTag(knownPaths: readonly string[], fieldsTag: string, fieldsRegistry?: FieldsLookup): readonly string[] | null {
  return decodeFieldsTagCore(knownPaths, fieldsTag, fieldsRegistry);
}
