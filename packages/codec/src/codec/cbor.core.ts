import { type JsonValue, UnimplementedError } from "@dyffr/contracts";

export function encodeCanonicalCborCore(_value: JsonValue): Uint8Array {
  throw new UnimplementedError("encodeCanonicalCbor");
}

export function decodeCanonicalCborCore(_bytes: Uint8Array): JsonValue {
  throw new UnimplementedError("decodeCanonicalCbor");
}
