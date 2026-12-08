import { UnimplementedError } from "@dyffr/codec";
import type { IntentRecord } from "./store.types";

export function encodeIntentRecordCore(_record: IntentRecord): Uint8Array {
  throw new UnimplementedError("encodeIntentRecord");
}

export function decodeIntentRecordCore(_bytes: Uint8Array): IntentRecord {
  throw new UnimplementedError("decodeIntentRecord");
}
