import {
  type Blake3Hasher,
  type FieldsLookup,
  ViewSigError,
  blake3Digest,
  compareUtf8,
  decodeBase64Url,
  encodeBase64Url,
  encodeUtf8,
  normalizeDotPath,
} from "@dyffr/contracts";

const B64_TAG_RE: RegExp = /^[A-Za-z0-9_-]+$/;

function uniqueSortedPaths(paths: readonly string[]): readonly string[] {
  const out: string[] = [];
  for (const path of paths.map((p) => normalizeDotPath(p)).toSorted(compareUtf8)) {
    if (out[out.length - 1] !== path) out.push(path);
  }
  return out;
}

function computeBitsetTag(sortedKnown: readonly string[], sortedSelected: readonly string[]): string | null {
  const byteLen = Math.max(1, Math.ceil(sortedKnown.length / 8));
  const bytes = new Uint8Array(byteLen);
  for (const field of sortedSelected) {
    const idx = sortedKnown.indexOf(field);
    if (idx === -1) return null;
    const byteIdx = Math.floor(idx / 8);
    bytes[byteIdx] = (bytes[byteIdx] ?? 0) | (1 << (idx % 8));
  }
  return `f${encodeBase64Url(bytes)}`;
}

function computeDigestFieldsTag(sortedSelected: readonly string[], hasher?: Blake3Hasher): string {
  const payload = encodeUtf8(`dyffr:fields:v1:${sortedSelected.join("\0")}`);
  const digest = hasher ? hasher(payload) : blake3Digest(payload, 16);
  return `d${encodeBase64Url(digest).slice(0, 4)}`;
}

function decodeBitsetTag(sortedKnown: readonly string[], body: string): readonly string[] {
  const bytes = decodeBase64Url(body);
  if (bytes === null) throw new ViewSigError("INVALID_VIEWSIG", "Malformed bitset fieldsTag");
  const out: string[] = [];
  for (let byteIdx = 0; byteIdx < bytes.length; byteIdx++) {
    const byteVal = bytes[byteIdx] ?? 0;
    for (let bit = 0; bit < 8; bit++) {
      if ((byteVal & (1 << bit)) === 0) continue;
      const path = sortedKnown[byteIdx * 8 + bit];
      if (path === undefined) throw new ViewSigError("INVALID_VIEWSIG", "Fields bitset out of schema bounds");
      out.push(path);
    }
  }
  return out;
}

export function encodeFieldsTagCore(
  knownPaths: readonly string[],
  selectedFields: readonly string[],
  closedSchema: boolean,
  hasher?: Blake3Hasher,
): string {
  const sortedKnown = uniqueSortedPaths(knownPaths);
  const sortedSelected = uniqueSortedPaths(selectedFields);
  if (closedSchema && sortedKnown.length <= 64) {
    const bitsetTag = computeBitsetTag(sortedKnown, sortedSelected);
    if (bitsetTag !== null) return bitsetTag;
  }
  return computeDigestFieldsTag(sortedSelected, hasher);
}

export function decodeFieldsTagCore(
  knownPaths: readonly string[],
  fieldsTag: string,
  fieldsRegistry?: FieldsLookup,
): readonly string[] | null {
  const kind = fieldsTag.charAt(0);
  const body = fieldsTag.slice(1);
  if (kind === "f") {
    if (body.length === 0) throw new ViewSigError("INVALID_VIEWSIG", "Empty bitset fieldsTag");
    return decodeBitsetTag(uniqueSortedPaths(knownPaths), body);
  }
  if (kind === "d" && body.length === 4 && B64_TAG_RE.test(body)) {
    if (fieldsRegistry === undefined) return null;
    return typeof fieldsRegistry === "function" ? fieldsRegistry(body) : fieldsRegistry.resolve(body);
  }
  throw new ViewSigError("INVALID_VIEWSIG", `Invalid fieldsTag "${fieldsTag}"`);
}
