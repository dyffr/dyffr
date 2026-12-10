import {
  constants,
  chmodSync,
  closeSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { type CryptoProvider, assertSafeId, encodeBase64Url, encodeUtf8 } from "@dyffr/contracts";

export function resolveSecretKeyPathCore(binName: string, stateHome?: string): string {
  const root = stateHome ?? process.env["XDG_STATE_HOME"] ?? join(homedir(), ".local", "state");
  return join(root, assertSafeId(binName, "binName"), "secret.key");
}

export function formatSecretHmacCore(key: Uint8Array, value: string, fieldPath?: string): string {
  const msg = encodeUtf8(`dyffr:v1:${fieldPath ?? ""}\0${value}`);
  const digest = new Bun.CryptoHasher("sha256", key).update(msg).digest();
  return `hmac:${encodeBase64Url(digest.subarray(0, 16))}`;
}

function loadOrCreateSecretKey(keyPath: string): Uint8Array {
  try {
    const existing = readFileSync(keyPath);
    if (existing.length === 32) {
      chmodSync(keyPath, 0o600);
      return existing;
    }
  } catch {
    mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 });
    chmodSync(dirname(keyPath), 0o700);
  }
  const key = crypto.getRandomValues(new Uint8Array(32));
  const tmpPath = `${keyPath}.tmp.${String(process.pid)}.${crypto.randomUUID().slice(0, 8)}`;
  const fd = openSync(tmpPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  try {
    writeSync(fd, key);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  chmodSync(tmpPath, 0o600);
  try {
    linkSync(tmpPath, keyPath);
    unlinkSync(tmpPath);
    return key;
  } catch {
    try {
      const winner = readFileSync(keyPath);
      if (winner.length === 32) {
        unlinkSync(tmpPath);
        return winner;
      }
    } catch (readErr) {
      void readErr;
    }
    renameSync(tmpPath, keyPath);
    return key;
  }
}

export function createEphemeralCryptoProviderCore(): CryptoProvider {
  const key = crypto.getRandomValues(new Uint8Array(32));
  return {
    hmac: (value: string, fieldPath?: string): string => formatSecretHmacCore(key, value, fieldPath),
    versionId: (value: string): string => formatSecretHmacCore(key, value),
  };
}

export function createDefaultCryptoProviderCore(binName: string, stateHome?: string): CryptoProvider {
  const keyPath = resolveSecretKeyPathCore(binName, stateHome);
  let cachedKey: Uint8Array | null = null;
  const getKey = (): Uint8Array => {
    if (cachedKey === null) cachedKey = loadOrCreateSecretKey(keyPath);
    return cachedKey;
  };
  return {
    hmac: (value: string, fieldPath?: string): string => formatSecretHmacCore(getKey(), value, fieldPath),
    versionId: (value: string): string => formatSecretHmacCore(getKey(), value),
  };
}
