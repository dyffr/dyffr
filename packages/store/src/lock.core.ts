import { UnimplementedError } from "@dyffr/contracts";
import type { FileLockHandle } from "./store.types";

export function acquireFlockCore(_lockPath: string): FileLockHandle {
  throw new UnimplementedError("acquireFlock");
}

export function tryAcquireFlockCore(_lockPath: string): FileLockHandle | null {
  throw new UnimplementedError("tryAcquireFlock");
}

export function releaseFlockCore(_handle: FileLockHandle): void {
  throw new UnimplementedError("releaseFlock");
}
