import { WIRE_PREFIX_CHARS } from "./frame.types";

const B64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const UTF8_ENCODER = new TextEncoder();
const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });
const HEX_PATTERN = /^[0-9a-fA-F]*$/;

function b64CharValue(code: number): number {
  if (code >= 65 && code <= 90) return code - 65;
  if (code >= 97 && code <= 122) return code - 71;
  if (code >= 48 && code <= 57) return code + 4;
  if (code === 45) return 62;
  if (code === 95) return 63;
  return -1;
}

function decodeB64Quad(encoded: string, offset: number): number | null {
  const c0 = b64CharValue(encoded.charCodeAt(offset));
  const c1 = b64CharValue(encoded.charCodeAt(offset + 1));
  const c2 = offset + 2 < encoded.length ? b64CharValue(encoded.charCodeAt(offset + 2)) : 0;
  const c3 = offset + 3 < encoded.length ? b64CharValue(encoded.charCodeAt(offset + 3)) : 0;
  if (Math.min(c0, c1, c2, c3) < 0) return null;
  return (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
}

export function encodeUtf8Core(text: string): Uint8Array {
  return UTF8_ENCODER.encode(text);
}

export function decodeUtf8Core(bytes: Uint8Array): string {
  return UTF8_DECODER.decode(bytes);
}

export function bytesEqualCore(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function compareBytesCore(a: Uint8Array, b: Uint8Array): number {
  const minLen = Math.min(a.length, b.length);
  for (let i = 0; i < minLen; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return a.length - b.length;
}

export function concatBytesCore(chunks: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}

export function compareUtf8Core(a: string, b: string): number {
  return compareBytesCore(encodeUtf8Core(a), encodeUtf8Core(b));
}

export function matchesDigestPrefixCore(fullOrPrefix: string, candidate: string): boolean {
  if (fullOrPrefix.length === 0 || candidate.length === 0) return false;
  if (fullOrPrefix === candidate) return true;
  if (fullOrPrefix.length === WIRE_PREFIX_CHARS && candidate.length > WIRE_PREFIX_CHARS) {
    return candidate.startsWith(fullOrPrefix);
  }
  if (candidate.length === WIRE_PREFIX_CHARS && fullOrPrefix.length > WIRE_PREFIX_CHARS) {
    return fullOrPrefix.startsWith(candidate);
  }
  return false;
}

export function findUniquePrefixHitCore(candidates: readonly string[], fullOrPrefix: string): "miss" | "ambiguous" | string {
  if (candidates.includes(fullOrPrefix)) return fullOrPrefix;
  const hits: string[] = [];
  for (const candidate of candidates) {
    if (matchesDigestPrefixCore(fullOrPrefix, candidate)) hits.push(candidate);
  }
  if (hits.length === 0) return "miss";
  return hits.length === 1 && hits[0] !== undefined ? hits[0] : "ambiguous";
}

export function toHexCore(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

export function fromHexCore(hex: string): Uint8Array | null {
  if (hex.length % 2 !== 0 || !HEX_PATTERN.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    out[i / 2] = Number.parseInt(hex.slice(i, i + 2), 16);
  }
  return out;
}

export function encodeBase64UrlCore(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    if (b0 === undefined) continue;
    const b1 = bytes[i + 1];
    const b2 = bytes[i + 2];
    const n = (b0 << 16) | ((b1 ?? 0) << 8) | (b2 ?? 0);
    out += B64URL_ALPHABET.charAt((n >>> 18) & 63) + B64URL_ALPHABET.charAt((n >>> 12) & 63);
    if (b1 !== undefined) out += B64URL_ALPHABET.charAt((n >>> 6) & 63);
    if (b2 !== undefined) out += B64URL_ALPHABET.charAt(n & 63);
  }
  return out;
}

export function decodeBase64UrlCore(encoded: string): Uint8Array | null {
  if (encoded.length === 0) return new Uint8Array(0);
  const rem = encoded.length % 4;
  if (rem === 1) return null;
  let tail = 0;
  if (rem === 2) tail = 1;
  else if (rem === 3) tail = 2;
  const outLen = Math.floor(encoded.length / 4) * 3 + tail;
  const out = new Uint8Array(outLen);
  let outIdx = 0;
  for (let i = 0; i < encoded.length; i += 4) {
    const n = decodeB64Quad(encoded, i);
    if (n === null) return null;
    out[outIdx++] = (n >>> 16) & 255;
    if (outIdx < outLen) out[outIdx++] = (n >>> 8) & 255;
    if (outIdx < outLen) out[outIdx++] = n & 255;
  }
  return out;
}
