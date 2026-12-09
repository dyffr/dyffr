import type { Blake3Hasher, FieldsLookup, FieldsRegistry, ParsedToken, ViewSig } from "@dyffr/contracts";
import { decodeFieldsTagCore, encodeFieldsTagCore } from "./token-tag.core";
import {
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

class MapFieldsRegistry implements FieldsRegistry {
  private readonly entries: Map<string, readonly string[]>;

  public constructor(initial: readonly (readonly [string, readonly string[]])[]) {
    this.entries = new Map<string, readonly string[]>(initial);
  }

  public resolve(fieldsDigest4: string): readonly string[] | null {
    return this.entries.get(fieldsDigest4) ?? null;
  }

  public register(fields: readonly string[]): string {
    const digest4 = encodeFieldsTagCore([], fields, false).slice(1);
    const sorted = [...fields].toSorted();
    const deduped: string[] = [];
    for (const field of sorted) {
      if (deduped[deduped.length - 1] !== field) deduped.push(field);
    }
    this.entries.set(digest4, deduped);
    return digest4;
  }
}

export function createFieldsRegistry(initial?: Readonly<Record<string, readonly string[]>>): FieldsRegistry {
  return new MapFieldsRegistry(initial === undefined ? [] : Object.entries(initial));
}
