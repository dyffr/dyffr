import type { JsonObject, JsonValue } from "./common.types";
import { DyffrDomainError } from "./errors.types";

interface CborByteDeps {
  readonly encodeUtf8: (text: string) => Uint8Array;
  readonly decodeUtf8: (bytes: Uint8Array) => string;
  readonly compareBytes: (a: Uint8Array, b: Uint8Array) => number;
  readonly concatBytes: (chunks: readonly Uint8Array[]) => Uint8Array;
  readonly isJsonArray: (value: JsonValue) => value is readonly JsonValue[];
  readonly isForbiddenKey: (key: string) => boolean;
}

type DecodeCursor = { readonly bytes: Uint8Array; readonly dv: DataView; readonly offset: number };

function cborError(message: string): DyffrDomainError {
  return new DyffrDomainError("CborError", "INVALID_CBOR", message);
}

function taggedBytes(marker: number, width: number, write: (dv: DataView) => void): Uint8Array {
  const out = new Uint8Array(width);
  out[0] = marker;
  write(new DataView(out.buffer));
  return out;
}

function encodeUintHeader(major: number, n: number): Uint8Array {
  const base = major << 5;
  if (n < 24) return new Uint8Array([base | n]);
  if (n <= 0xff) return new Uint8Array([base | 24, n]);
  if (n <= 0xffff) return taggedBytes(base | 25, 3, (dv) => dv.setUint16(1, n, false));
  if (n <= 0xffffffff) return taggedBytes(base | 26, 5, (dv) => dv.setUint32(1, n, false));
  return taggedBytes(base | 27, 9, (dv) => dv.setBigUint64(1, BigInt(n), false));
}

function decodeFloat16(half: number): number {
  const exp = (half >>> 10) & 0x1f;
  const mant = half & 0x3ff;
  const sign = (half & 0x8000) !== 0 ? -1 : 1;
  if (exp === 0) return sign * mant * 2 ** -24;
  if (exp === 31) return mant === 0 ? sign * Number.POSITIVE_INFINITY : Number.NaN;
  return sign * (1 + mant / 1024) * 2 ** (exp - 15);
}

function encodeFloat16Bits(n: number): number | null {
  const f32 = new Uint8Array(4);
  const dv = new DataView(f32.buffer);
  dv.setFloat32(0, n, false);
  const bits = dv.getUint32(0, false);
  const sign = (bits >>> 16) & 0x8000;
  const exp = ((bits >>> 23) & 0xff) - 127 + 15;
  const mant = bits & 0x7fffff;
  if (exp >= 31) return null;
  let h: number;
  if (exp <= 0) {
    const shift = 1 - exp;
    if (shift > 10) return null;
    const fullMant = 0x800000 | mant;
    if ((fullMant & ((1 << (13 + shift)) - 1)) !== 0) return null;
    h = sign | (fullMant >>> (13 + shift));
  } else {
    if ((mant & 0x1fff) !== 0) return null;
    h = sign | (exp << 10) | (mant >>> 13);
  }
  return decodeFloat16(h) === n ? h : null;
}

function encodeFloat(n: number): Uint8Array {
  const h = encodeFloat16Bits(n);
  if (h !== null) return taggedBytes(0xf9, 3, (dv) => dv.setUint16(1, h, false));
  const f32 = taggedBytes(0xfa, 5, (dv) => dv.setFloat32(1, n, false));
  if (new DataView(f32.buffer).getFloat32(1, false) === n) return f32;
  return taggedBytes(0xfb, 9, (dv) => dv.setFloat64(1, n, false));
}

function encodeNumber(raw: number): Uint8Array {
  if (!Number.isFinite(raw)) throw new DyffrDomainError("CborError", "INVALID_NUMBER", "CBOR rejects NaN and Infinity");
  const n = Object.is(raw, -0) ? 0 : raw;
  if (!Number.isSafeInteger(n)) return encodeFloat(n);
  return n >= 0 ? encodeUintHeader(0, n) : encodeUintHeader(1, -1 - n);
}

function encodeObject(obj: JsonObject, deps: CborByteDeps): Uint8Array {
  const keyed: { readonly keyBytes: Uint8Array; readonly fullKey: Uint8Array; readonly valBytes: Uint8Array }[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const keyBytes = deps.encodeUtf8(k.normalize("NFC"));
    keyed.push({
      keyBytes,
      fullKey: deps.concatBytes([encodeUintHeader(3, keyBytes.length), keyBytes]),
      valBytes: encodeCborCore(v, deps),
    });
  }
  const sorted = keyed.toSorted((a, b) => deps.compareBytes(a.keyBytes, b.keyBytes));
  const chunks: Uint8Array[] = [encodeUintHeader(5, sorted.length)];
  for (let i = 0; i < sorted.length; i++) {
    const entry = sorted[i];
    if (entry === undefined) continue;
    const prev = i > 0 ? sorted[i - 1] : undefined;
    if (prev !== undefined && deps.compareBytes(prev.keyBytes, entry.keyBytes) === 0) throw cborError("Duplicate NFC key in CBOR map");
    chunks.push(entry.fullKey, entry.valBytes);
  }
  return deps.concatBytes(chunks);
}

export function encodeCborCore(value: JsonValue, deps: CborByteDeps): Uint8Array {
  if (value === undefined) throw cborError("CBOR rejects undefined values");
  if (value === null) return new Uint8Array([0xf6]);
  if (value === false) return new Uint8Array([0xf4]);
  if (value === true) return new Uint8Array([0xf5]);
  if (typeof value === "number") return encodeNumber(value);
  if (typeof value === "string") {
    const utf8 = deps.encodeUtf8(value.normalize("NFC"));
    return deps.concatBytes([encodeUintHeader(3, utf8.length), utf8]);
  }
  if (deps.isJsonArray(value)) {
    const chunks: Uint8Array[] = [encodeUintHeader(4, value.length)];
    for (const item of value) chunks.push(encodeCborCore(item, deps));
    return deps.concatBytes(chunks);
  }
  if (typeof value !== "object") throw cborError(`Unsupported CBOR value type ${typeof value}`);
  return encodeObject(value, deps);
}

type UintSpec = { readonly width: number; readonly min: number; readonly message: string };

const UINT_SPECS: ReadonlyMap<number, UintSpec> = new Map([
  [24, { width: 1, min: 24, message: "Non-canonical 1-byte uint" }],
  [25, { width: 2, min: 0x100, message: "Non-canonical 2-byte uint" }],
  [26, { width: 4, min: 0x10000, message: "Non-canonical 4-byte uint" }],
  [27, { width: 8, min: 0, message: "Non-canonical or unsafe 8-byte uint" }],
]);

function readUintRaw(dv: DataView, pos: number, width: number): number | bigint {
  if (width === 1) return dv.getUint8(pos);
  if (width === 2) return dv.getUint16(pos, false);
  if (width === 4) return dv.getUint32(pos, false);
  return dv.getBigUint64(pos, false);
}

function readArg(cursor: DecodeCursor, addl: number): { readonly arg: number; readonly next: number } {
  if (addl < 24) return { arg: addl, next: cursor.offset };
  const spec = UINT_SPECS.get(addl);
  if (spec === undefined || cursor.offset + spec.width > cursor.bytes.length) throw cborError("Invalid or truncated CBOR argument");
  const raw = readUintRaw(cursor.dv, cursor.offset, spec.width);
  if (typeof raw === "bigint") {
    if (raw <= 0xffffffffn || raw > BigInt(Number.MAX_SAFE_INTEGER)) throw cborError(spec.message);
    return { arg: Number(raw), next: cursor.offset + spec.width };
  }
  if (raw < spec.min) throw cborError(spec.message);
  return { arg: raw, next: cursor.offset + spec.width };
}

type FloatBody = { readonly num: number; readonly width: number };

function readFloatBody(cursor: DecodeCursor, addl: number): FloatBody {
  if (addl === 25 && cursor.offset + 2 <= cursor.bytes.length)
    return { num: decodeFloat16(cursor.dv.getUint16(cursor.offset, false)), width: 2 };
  if (addl === 26 && cursor.offset + 4 <= cursor.bytes.length) return { num: cursor.dv.getFloat32(cursor.offset, false), width: 4 };
  if (addl === 27 && cursor.offset + 8 <= cursor.bytes.length) return { num: cursor.dv.getFloat64(cursor.offset, false), width: 8 };
  throw cborError("Unsupported simple or float value");
}

function checkCanonicalFloat(num: number, width: number): void {
  if (!Number.isFinite(num) || Object.is(num, -0) || Number.isSafeInteger(num)) throw cborError("Non-canonical float encoding");
  if (encodeFloat(num).length !== width + 1) throw cborError("Float not in shortest form");
}

function decodeSimpleOrFloat(cursor: DecodeCursor, addl: number): { readonly value: JsonValue; readonly next: number } {
  if (addl === 20) return { value: false, next: cursor.offset };
  if (addl === 21) return { value: true, next: cursor.offset };
  if (addl === 22) return { value: null, next: cursor.offset };
  const body = readFloatBody(cursor, addl);
  checkCanonicalFloat(body.num, body.width);
  return { value: body.num, next: cursor.offset + body.width };
}

type TextResult = { readonly text: string; readonly bytes: Uint8Array; readonly next: number };

function decodeCborText(cursor: DecodeCursor, len: number, deps: CborByteDeps): TextResult {
  if (cursor.offset + len > cursor.bytes.length) throw cborError("Truncated text string");
  const slice = cursor.bytes.subarray(cursor.offset, cursor.offset + len);
  const text = deps.decodeUtf8(slice);
  if (text.normalize("NFC") !== text) throw cborError("Non-NFC text string in canonical CBOR");
  return { text, bytes: slice, next: cursor.offset + len };
}

function decodeCborMap(cursor: DecodeCursor, count: number, deps: CborByteDeps): { readonly value: JsonObject; readonly next: number } {
  let offset = cursor.offset;
  let prevKeyBytes: Uint8Array | null = null;
  const entries: [string, JsonValue][] = [];
  for (let i = 0; i < count; i++) {
    const hdr = cursor.bytes[offset];
    if (hdr === undefined || hdr >> 5 !== 3) throw cborError("Map key must be text string");
    const keyArg = readArg({ bytes: cursor.bytes, dv: cursor.dv, offset: offset + 1 }, hdr & 0x1f);
    const keyRes = decodeCborText({ bytes: cursor.bytes, dv: cursor.dv, offset: keyArg.next }, keyArg.arg, deps);
    if (deps.isForbiddenKey(keyRes.text)) throw cborError("Forbidden map key");
    if (prevKeyBytes !== null && deps.compareBytes(prevKeyBytes, keyRes.bytes) >= 0) {
      throw cborError("Map keys not in strict UTF-8 byte order");
    }
    prevKeyBytes = keyRes.bytes;
    const valRes = decodeItem({ bytes: cursor.bytes, dv: cursor.dv, offset: keyRes.next }, deps);
    entries.push([keyRes.text, valRes.value]);
    offset = valRes.next;
  }
  return { value: Object.fromEntries(entries), next: offset };
}

function decodeItem(cursor: DecodeCursor, deps: CborByteDeps): { readonly value: JsonValue; readonly next: number } {
  const initial = cursor.bytes[cursor.offset];
  if (initial === undefined) throw cborError("Unexpected end of CBOR input");
  const major = initial >> 5;
  const addl = initial & 0x1f;
  const bodyCursor: DecodeCursor = { bytes: cursor.bytes, dv: cursor.dv, offset: cursor.offset + 1 };
  if (major === 7) return decodeSimpleOrFloat(bodyCursor, addl);
  const { arg, next } = readArg(bodyCursor, addl);
  const nextCursor: DecodeCursor = { bytes: cursor.bytes, dv: cursor.dv, offset: next };
  if (major === 0) return { value: arg, next };
  if (major === 1) {
    if (arg >= Number.MAX_SAFE_INTEGER) throw cborError("Negative CBOR int exceeds safe integer range");
    return { value: -1 - arg, next };
  }
  if (major === 3) {
    const res = decodeCborText(nextCursor, arg, deps);
    return { value: res.text, next: res.next };
  }
  if (major === 4) {
    const items: JsonValue[] = [];
    let pos = next;
    for (let i = 0; i < arg; i++) {
      const elem = decodeItem({ bytes: cursor.bytes, dv: cursor.dv, offset: pos }, deps);
      items.push(elem.value);
      pos = elem.next;
    }
    return { value: items, next: pos };
  }
  if (major === 5) return decodeCborMap(nextCursor, arg, deps);
  throw cborError(`Unsupported CBOR major type ${String(major)}`);
}

export function decodeCborCore(bytes: Uint8Array, deps: CborByteDeps): JsonValue {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const res = decodeItem({ bytes, dv, offset: 0 }, deps);
  if (res.next !== bytes.length) throw cborError("Trailing bytes after CBOR root");
  return res.value;
}
