import { blake3DigestCore } from "./blake3.core";

export function blake3Digest(input: Uint8Array, outLen = 16): Uint8Array {
  return blake3DigestCore(input, outLen);
}
