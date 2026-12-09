import { FFIType, dlopen } from "bun:ffi";
import { constants, closeSync, mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import { StoreError } from "@dyffr/contracts";
import type { FileLockHandle } from "./store.types";

const LOCK_EX = 2;
const LOCK_NB = 4;
const LOCK_UN = 8;

type FlockLib = {
  readonly symbols: {
    readonly flock: (fd: number, operation: number) => number;
  };
};

let cachedLib: FlockLib | null = null;

function getFlockLib(): FlockLib {
  if (cachedLib !== null) return cachedLib;
  const libName = process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6";
  cachedLib = dlopen(libName, {
    flock: {
      args: [FFIType.i32, FFIType.i32],
      returns: FFIType.i32,
    },
  });
  return cachedLib;
}

function openLockFd(lockPath: string): number {
  mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
  return openSync(lockPath, constants.O_CREAT | constants.O_RDWR, 0o600);
}

export function acquireFlockCore(lockPath: string): FileLockHandle {
  const fd = openLockFd(lockPath);
  if (getFlockLib().symbols.flock(fd, LOCK_EX) !== 0) {
    closeSync(fd);
    throw new StoreError("LOCK_CONTENTION", `Failed to acquire flock on "${lockPath}"`);
  }
  return { path: lockPath, fd };
}

export function tryAcquireFlockCore(lockPath: string): FileLockHandle | null {
  const fd = openLockFd(lockPath);
  if (getFlockLib().symbols.flock(fd, LOCK_EX | LOCK_NB) !== 0) {
    closeSync(fd);
    return null;
  }
  return { path: lockPath, fd };
}

export function releaseFlockCore(handle: FileLockHandle): void {
  try {
    getFlockLib().symbols.flock(handle.fd, LOCK_UN);
  } finally {
    closeSync(handle.fd);
  }
}
