import { type Blake3Hasher, type FieldsLookup, type ParsedToken, UnimplementedError, type ViewSig } from "@dyffr/contracts";
import type { DigestPrefixMatch } from "./token.types";

export function percentEncodeTokenPartCore(_value: string): string {
  throw new UnimplementedError("percentEncodeTokenPart");
}

export function percentDecodeTokenPartCore(_value: string): string {
  throw new UnimplementedError("percentDecodeTokenPart");
}

export function matchesDigestPrefixCore(_fullOrPrefix: string, _candidate: string): boolean {
  throw new UnimplementedError("matchesDigestPrefix");
}

export function resolveDigestPrefixCore(_candidates: readonly string[], _fullOrPrefix: string): DigestPrefixMatch {
  throw new UnimplementedError("resolveDigestPrefix");
}

export function parseTokenCore(_tokenStr: string): ParsedToken {
  throw new UnimplementedError("parseToken");
}

export function formatTokenCore(_token: ParsedToken): string {
  throw new UnimplementedError("formatToken");
}

export function parseViewSigCore(_raw: string): ViewSig {
  throw new UnimplementedError("parseViewSig");
}

export function formatViewSigCore(_viewSig: ViewSig): string {
  throw new UnimplementedError("formatViewSig");
}

export function encodeFieldsTagCore(
  _knownPaths: readonly string[],
  _selectedFields: readonly string[],
  _closedSchema: boolean,
  _hasher?: Blake3Hasher,
): string {
  throw new UnimplementedError("encodeFieldsTag");
}

export function decodeFieldsTagCore(
  _knownPaths: readonly string[],
  _fieldsTag: string,
  _fieldsRegistry?: FieldsLookup,
): readonly string[] | null {
  throw new UnimplementedError("decodeFieldsTag");
}
