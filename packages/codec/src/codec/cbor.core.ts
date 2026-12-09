import { type JsonValue, decodeCbor, encodeCbor } from "@dyffr/contracts";

export function encodeCanonicalCborCore(value: JsonValue): Uint8Array {
  return encodeCbor(value);
}

export function decodeCanonicalCborCore(bytes: Uint8Array): JsonValue {
  return decodeCbor(bytes);
}
