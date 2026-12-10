import { compareBytes, concatBytes, decodeUtf8, encodeUtf8 } from "./bytes.wire";
import { decodeCborCore, encodeCborCore } from "./cbor.core";
import type { JsonValue } from "./common.types";
import { isForbiddenKey, isJsonArray } from "./json.wire";

const CBOR_DEPS = { compareBytes, concatBytes, encodeUtf8, decodeUtf8, isJsonArray, isForbiddenKey };

export function encodeCbor(value: JsonValue): Uint8Array {
  return encodeCborCore(value, CBOR_DEPS);
}

export function decodeCbor(bytes: Uint8Array): JsonValue {
  return decodeCborCore(bytes, CBOR_DEPS);
}
