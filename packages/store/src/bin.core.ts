import { type BaselineEntry, UnimplementedError } from "@dyffr/contracts";

export function encodeBinRecordCore(_entry: BaselineEntry): Uint8Array {
  throw new UnimplementedError("encodeBinRecord");
}

export function decodeBinRecordCore(_bytes: Uint8Array, _scope: string, _expectedStateOrPrefix?: string): BaselineEntry {
  throw new UnimplementedError("decodeBinRecord");
}
