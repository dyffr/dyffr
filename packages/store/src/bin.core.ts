import { UnimplementedError } from "@dyffr/codec";
import type { BaselineEntry } from "./store.types";

export function encodeBinRecordCore(_entry: BaselineEntry): Uint8Array {
  throw new UnimplementedError("encodeBinRecord");
}

export function decodeBinRecordCore(_bytes: Uint8Array, _scope: string, _expectedStateOrPrefix?: string): BaselineEntry {
  throw new UnimplementedError("decodeBinRecord");
}
