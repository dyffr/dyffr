import {
  bytesEqualCore,
  compareBytesCore,
  compareUtf8Core,
  concatBytesCore,
  decodeBase64UrlCore,
  decodeUtf8Core,
  encodeBase64UrlCore,
  encodeUtf8Core,
  findUniquePrefixHitCore,
  fromHexCore,
  matchesDigestPrefixCore,
  toHexCore,
} from "./bytes.core";

export function encodeUtf8(text: string): Uint8Array {
  return encodeUtf8Core(text);
}

export function decodeUtf8(bytes: Uint8Array): string {
  return decodeUtf8Core(bytes);
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return bytesEqualCore(a, b);
}

export function compareBytes(a: Uint8Array, b: Uint8Array): number {
  return compareBytesCore(a, b);
}

export function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  return concatBytesCore(chunks);
}

export function compareUtf8(a: string, b: string): number {
  return compareUtf8Core(a, b);
}

export function matchesDigestPrefix(fullOrPrefix: string, candidate: string): boolean {
  return matchesDigestPrefixCore(fullOrPrefix, candidate);
}

export function findUniquePrefixHit(candidates: readonly string[], fullOrPrefix: string): "miss" | "ambiguous" | string {
  return findUniquePrefixHitCore(candidates, fullOrPrefix);
}

export function toHex(bytes: Uint8Array): string {
  return toHexCore(bytes);
}

export function fromHex(hex: string): Uint8Array | null {
  return fromHexCore(hex);
}

export function encodeBase64Url(bytes: Uint8Array): string {
  return encodeBase64UrlCore(bytes);
}

export function decodeBase64Url(encoded: string): Uint8Array | null {
  return decodeBase64UrlCore(encoded);
}
