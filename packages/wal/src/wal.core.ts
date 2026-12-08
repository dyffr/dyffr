import { UnimplementedError } from "@dyffr/codec";
import type { IntentWal, WalConfig } from "./wal.types";

export function createIntentWal(_config?: WalConfig): IntentWal {
  throw new UnimplementedError("createIntentWal");
}
