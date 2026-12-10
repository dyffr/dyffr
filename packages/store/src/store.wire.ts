import type { BaselineEntry, CryptoProvider, IntentRecord, ScopeMetadata, StoreBundle } from "@dyffr/contracts";
import { decodeBinRecordCore, decodeVerifiedBaselineCore, encodeBinRecordCore } from "./bin.core";
import { createFsStoreCore, parseScopeMetaTextCore, resolveCacheRootCore } from "./fs.core";
import { decodeIntentRecordCore, encodeIntentRecordCore } from "./intent.core";
import { acquireFlockCore, releaseFlockCore, tryAcquireFlockCore } from "./lock.core";
import {
  createDefaultCryptoProviderCore,
  createEphemeralCryptoProviderCore,
  formatSecretHmacCore,
  resolveSecretKeyPathCore,
} from "./secrets.core";
import type { FileLockHandle, FsStoreOptions } from "./store.types";

export function encodeBinRecord(entry: BaselineEntry): Uint8Array {
  return encodeBinRecordCore(entry);
}

export function decodeBinRecord(bytes: Uint8Array, scope: string, expectedStateOrPrefix?: string): BaselineEntry {
  return decodeBinRecordCore(bytes, scope, expectedStateOrPrefix);
}

export function decodeVerifiedBaseline(
  bytes: Uint8Array,
  scope: string,
  expectedStateOrPrefix: string,
  onCorrupt: () => Promise<void> | void,
): Promise<BaselineEntry | null> {
  return decodeVerifiedBaselineCore(bytes, scope, expectedStateOrPrefix, onCorrupt);
}

export function encodeIntentRecord(record: IntentRecord): Uint8Array {
  return encodeIntentRecordCore(record);
}

export function decodeIntentRecord(bytes: Uint8Array): IntentRecord {
  return decodeIntentRecordCore(bytes);
}

export function resolveCacheRoot(binName: string, cacheDir?: string): string {
  return resolveCacheRootCore(binName, cacheDir);
}

export function createFsStore(options: FsStoreOptions): StoreBundle {
  return createFsStoreCore(options, {
    encodeBin: encodeBinRecordCore,
    decodeBin: decodeBinRecordCore,
    decodeVerified: decodeVerifiedBaselineCore,
    encodeIntent: encodeIntentRecordCore,
    decodeIntent: decodeIntentRecordCore,
    createCrypto: createDefaultCryptoProviderCore,
    tryLock: tryAcquireFlockCore,
    unlock: releaseFlockCore,
  });
}

export function acquireFlock(lockPath: string): FileLockHandle {
  return acquireFlockCore(lockPath);
}

export function tryAcquireFlock(lockPath: string): FileLockHandle | null {
  return tryAcquireFlockCore(lockPath);
}

export function releaseFlock(handle: FileLockHandle): void {
  releaseFlockCore(handle);
}

export function resolveSecretKeyPath(binName: string, stateHome?: string): string {
  return resolveSecretKeyPathCore(binName, stateHome);
}

export function formatSecretHmac(key: Uint8Array, value: string, fieldPath?: string): string {
  return formatSecretHmacCore(key, value, fieldPath);
}

export function createEphemeralCryptoProvider(): CryptoProvider {
  return createEphemeralCryptoProviderCore();
}

export function createDefaultCryptoProvider(binName: string, stateHome?: string): CryptoProvider {
  return createDefaultCryptoProviderCore(binName, stateHome);
}

export function parseScopeMetaText(text: string): ScopeMetadata | null {
  return parseScopeMetaTextCore(text);
}
