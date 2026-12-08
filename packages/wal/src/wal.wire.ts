import type { FramePayload } from "@dyffr/contracts";
import { createIntentWalCore, formatAmbiguousFrameCore } from "./wal.core";
import type { IntentWal, WalConfig } from "./wal.types";

export function createIntentWal(config?: WalConfig): IntentWal {
  return createIntentWalCore(config);
}

export function formatAmbiguousFrame(opId: string): FramePayload {
  return formatAmbiguousFrameCore(opId);
}
