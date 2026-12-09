import { compareBytes, decodeUtf8, encodeUtf8 } from "./bytes.wire";
import { decodeCborCore, encodeCborCore } from "./cbor.core";
import type { JsonValue } from "./common.types";

const CBOR_DEPS = { compareBytes, encodeUtf8, decodeUtf8 };

export function encodeCbor(value: JsonValue): Uint8Array {
  return encodeCborCore(value, CBOR_DEPS);
}

export function decodeCbor(bytes: Uint8Array): JsonValue {
  return decodeCborCore(bytes, CBOR_DEPS);
}
