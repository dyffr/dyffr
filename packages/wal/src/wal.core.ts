import { type FramePayload, UnimplementedError } from "@dyffr/contracts";
import type { IntentWal, WalConfig } from "./wal.types";

export function createIntentWalCore(_config?: WalConfig): IntentWal {
  throw new UnimplementedError("createIntentWal");
}

export function formatAmbiguousFrameCore(_opId: string): FramePayload {
  throw new UnimplementedError("formatAmbiguousFrame");
}
