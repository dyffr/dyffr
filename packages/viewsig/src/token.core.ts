import { type ParsedToken, type ViewSig, ViewSigError, matchesDigestPrefix } from "@dyffr/contracts";
import type { DigestPrefixMatch } from "./token.types";

const ESCAPE_MAP: Readonly<Record<string, string>> = {
  "%": "%25",
  ":": "%3A",
  "/": "%2F",
  "~": "%7E",
  ",": "%2C",
  " ": "%20",
};
const DIGEST_RE = /^[A-Za-z0-9_-]{8,22}$/;
const B64_TAG_RE = /^[A-Za-z0-9_-]+$/;
const HOP_RE = /^(0|[1-9][0-9]*)$/;
const UNESCAPED_PERCENT_RE = /%(?![0-9a-fA-F]{2})/;

interface ViewSigAcc {
  readonly fieldsTag?: string | undefined;
  readonly afterKey?: string | undefined;
  readonly cutKey?: string | undefined;
  readonly hop?: number | undefined;
}

function decodeTrailerPart(raw: string): string {
  try {
    return percentDecodeTokenPartCore(raw);
  } catch {
    throw new ViewSigError("INVALID_VIEWSIG", "Malformed percent escape in ViewSig");
  }
}

function withFieldsTag(acc: ViewSigAcc, tag: string): ViewSigAcc {
  if (acc.fieldsTag !== undefined) throw new ViewSigError("INVALID_VIEWSIG", "Duplicate fields tag");
  const body = tag.slice(1);
  if (tag.charAt(0) === "d" && body.length !== 4) {
    throw new ViewSigError("INVALID_VIEWSIG", "Digest fields tag must be 5 chars");
  }
  if (body.length === 0 || !B64_TAG_RE.test(body)) {
    throw new ViewSigError("INVALID_VIEWSIG", "Invalid fields tag encoding");
  }
  return { ...acc, fieldsTag: tag };
}

function applyViewSigTag(acc: ViewSigAcc, tag: string): ViewSigAcc {
  if (tag.length < 2) throw new ViewSigError("INVALID_VIEWSIG", "Empty or truncated ViewSig tag");
  const kind = tag.charAt(0);
  const body = tag.slice(1);
  switch (kind) {
    case "f":
    case "d":
      return withFieldsTag(acc, tag);
    case "a":
      if (acc.afterKey !== undefined) throw new ViewSigError("INVALID_VIEWSIG", "Duplicate afterKey tag");
      return { ...acc, afterKey: decodeTrailerPart(body) };
    case "c":
      if (acc.cutKey !== undefined) throw new ViewSigError("INVALID_VIEWSIG", "Duplicate cutKey tag");
      return { ...acc, cutKey: decodeTrailerPart(body) };
    case "h":
      if (acc.hop !== undefined || !HOP_RE.test(body)) throw new ViewSigError("INVALID_VIEWSIG", "Invalid hop tag");
      return { ...acc, hop: Number(body) };
    default:
      throw new ViewSigError("INVALID_VIEWSIG", `Unknown ViewSig tag "${kind}"`);
  }
}

function parseTokenPrefix(left: string): { readonly scope: string | null; readonly state: string } {
  const slashIdx = left.indexOf("/");
  if (slashIdx === -1) {
    if (!DIGEST_RE.test(left)) throw new ViewSigError("INVALID_TOKEN", "Invalid state digest");
    return { scope: null, state: left };
  }
  if (left.indexOf("/", slashIdx + 1) !== -1) throw new ViewSigError("INVALID_TOKEN", "Too many '/' separators in token");
  const scope = left.slice(0, slashIdx);
  const state = left.slice(slashIdx + 1);
  if (!DIGEST_RE.test(scope) || !DIGEST_RE.test(state)) {
    throw new ViewSigError("INVALID_TOKEN", "Invalid scope or state digest");
  }
  return { scope, state };
}

export function percentEncodeTokenPartCore(value: string): string {
  return value.replace(/[%:/~, ]/g, (ch) => ESCAPE_MAP[ch] ?? ch);
}

export function percentDecodeTokenPartCore(value: string): string {
  if (UNESCAPED_PERCENT_RE.test(value)) {
    throw new ViewSigError("INVALID_TOKEN", "Malformed percent escape");
  }
  try {
    return decodeURIComponent(value);
  } catch {
    throw new ViewSigError("INVALID_TOKEN", "Invalid UTF-8 percent escape");
  }
}

export function matchesDigestPrefixCore(fullOrPrefix: string, candidate: string): boolean {
  return matchesDigestPrefix(fullOrPrefix, candidate);
}

export function resolveDigestPrefixCore(candidates: readonly string[], fullOrPrefix: string): DigestPrefixMatch {
  if (candidates.includes(fullOrPrefix)) return { status: "hit", value: fullOrPrefix };
  const hits: string[] = [];
  for (const candidate of candidates) {
    if (matchesDigestPrefixCore(fullOrPrefix, candidate)) hits.push(candidate);
  }
  if (hits.length === 0) return { status: "miss" };
  const first = hits[0];
  if (hits.length === 1 && first !== undefined) return { status: "hit", value: first };
  return { status: "ambiguous" };
}

export function parseViewSigCore(raw: string): ViewSig {
  if (raw.length === 0) throw new ViewSigError("INVALID_VIEWSIG", "Empty ViewSig trailer");
  let acc: ViewSigAcc = {};
  for (const part of raw.split(",")) acc = applyViewSigTag(acc, part);
  return {
    fieldsTag: acc.fieldsTag,
    afterKey: acc.afterKey,
    cutKey: acc.cutKey,
    hop: acc.hop ?? 0,
  };
}

export function formatViewSigCore(viewSig: ViewSig): string {
  const parts: string[] = [];
  if (viewSig.fieldsTag !== undefined && viewSig.fieldsTag.length > 0) parts.push(viewSig.fieldsTag);
  if (viewSig.afterKey !== undefined) parts.push(`a${percentEncodeTokenPartCore(viewSig.afterKey)}`);
  if (viewSig.cutKey !== undefined) parts.push(`c${percentEncodeTokenPartCore(viewSig.cutKey)}`);
  if (viewSig.hop > 0) parts.push(`h${String(viewSig.hop)}`);
  return parts.join(",");
}

export function parseTokenCore(tokenStr: string): ParsedToken {
  if (tokenStr.length === 0 || /\s/.test(tokenStr)) throw new ViewSigError("INVALID_TOKEN", "Empty or whitespace token");
  const tildeIdx = tokenStr.indexOf("~");
  if (tildeIdx !== -1 && tokenStr.indexOf("~", tildeIdx + 1) !== -1) {
    throw new ViewSigError("INVALID_VIEWSIG", "Unexpected '~' in ViewSig");
  }
  const head = tildeIdx === -1 ? tokenStr : tokenStr.slice(0, tildeIdx);
  const viewSig = tildeIdx === -1 ? null : parseViewSigCore(tokenStr.slice(tildeIdx + 1));
  const colonIdx = head.indexOf(":");
  if (colonIdx <= 0 || head.indexOf(":", colonIdx + 1) !== -1) {
    throw new ViewSigError("INVALID_TOKEN", "Token must contain exactly one ':' separator");
  }
  const encodedCas = head.slice(colonIdx + 1);
  if (encodedCas.length === 0) throw new ViewSigError("INVALID_TOKEN", "Missing CAS in token");
  const { scope, state } = parseTokenPrefix(head.slice(0, colonIdx));
  return { scope, state, cas: percentDecodeTokenPartCore(encodedCas), viewSig };
}

export function formatTokenCore(token: ParsedToken): string {
  const prefix = token.scope !== null ? `${token.scope}/${token.state}` : token.state;
  const base = `${prefix}:${percentEncodeTokenPartCore(token.cas)}`;
  if (token.viewSig === null) return base;
  const trailer = formatViewSigCore(token.viewSig);
  return trailer.length > 0 ? `${base}~${trailer}` : base;
}
