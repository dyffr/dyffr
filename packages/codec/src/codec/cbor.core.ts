import type { JsonValue } from "../common.types";
import { UnimplementedError } from "../errors.types";

export function encodeCanonicalCborCore(_value: JsonValue): Uint8Array {
  throw new UnimplementedError("encodeCanonicalCbor");
}

export function decodeCanonicalCborCore(_bytes: Uint8Array): JsonValue {
  throw new UnimplementedError("decodeCanonicalCbor");
}
