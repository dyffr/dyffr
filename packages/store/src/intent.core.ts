import { type IntentRecord, UnimplementedError } from "@dyffr/contracts";

export function encodeIntentRecordCore(_record: IntentRecord): Uint8Array {
  throw new UnimplementedError("encodeIntentRecord");
}

export function decodeIntentRecordCore(_bytes: Uint8Array): IntentRecord {
  throw new UnimplementedError("decodeIntentRecord");
}
