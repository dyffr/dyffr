import { UnimplementedError } from "../errors.types";
import type { JsonValue } from "../schema/crypto.types";

export function encodeCanonicalCbor(_value: JsonValue): Uint8Array {
  throw new UnimplementedError("encodeCanonicalCbor");
}

export function decodeCanonicalCbor(_bytes: Uint8Array): JsonValue {
  throw new UnimplementedError("decodeCanonicalCbor");
}
