import { createIntentWalCore } from "./wal.core";
import type { IntentWal, WalConfig } from "./wal.types";

export function createIntentWal(config?: WalConfig): IntentWal {
  return createIntentWalCore(config);
}
