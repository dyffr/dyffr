import { UnimplementedError } from "@dyffr/codec";
import type { FileLockHandle } from "./store.types";

export function acquireFlock(_lockPath: string): FileLockHandle {
  throw new UnimplementedError("acquireFlock");
}

export function tryAcquireFlock(_lockPath: string): FileLockHandle | null {
  throw new UnimplementedError("tryAcquireFlock");
}

export function releaseFlock(_handle: FileLockHandle): void {
  throw new UnimplementedError("releaseFlock");
}
