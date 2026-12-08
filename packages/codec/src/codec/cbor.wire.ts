import type { JsonValue } from "../schema/crypto.types";
import { decodeCanonicalCborCore, encodeCanonicalCborCore } from "./cbor.core";

export function encodeCanonicalCbor(value: JsonValue): Uint8Array {
  return encodeCanonicalCborCore(value);
}

export function decodeCanonicalCbor(bytes: Uint8Array): JsonValue {
  return decodeCanonicalCborCore(bytes);
}
