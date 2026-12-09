import { constants, closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { type CryptoProvider, StoreError, encodeBase64Url, encodeUtf8 } from "@dyffr/contracts";

function sanitizeSegment(seg: string): string {
  if (seg.length === 0 || seg.includes("/") || seg.includes("\\") || seg === "." || seg === "..") {
    throw new StoreError("IO_ERROR", `Invalid secret path segment "${seg}"`);
  }
  return seg;
}

export function resolveSecretKeyPathCore(binName: string, stateHome?: string): string {
  const root = stateHome ?? process.env["XDG_STATE_HOME"] ?? join(homedir(), ".local", "state");
  return join(root, sanitizeSegment(binName), "secret.key");
}

export function formatSecretHmacCore(key: Uint8Array, value: string, fieldPath?: string): string {
  const msg = encodeUtf8(`dyffr:v1:${fieldPath ?? ""}\0${value}`);
  const digest = new Bun.CryptoHasher("sha256", key).update(msg).digest();
  return `hmac:${encodeBase64Url(digest.subarray(0, 16))}`;
}

function loadOrCreateSecretKey(keyPath: string): Uint8Array {
  try {
    const existing = readFileSync(keyPath);
    if (existing.length === 32) return existing;
  } catch {
    mkdirSync(dirname(keyPath), { recursive: true, mode: 0o700 });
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
  try {
    const linkFd = openSync(keyPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
    closeSync(linkFd);
    renameSync(tmpPath, keyPath);
    return key;
  } catch {
    try {
      renameSync(tmpPath, keyPath);
    } catch {
      return readFileSync(keyPath);
    }
    return readFileSync(keyPath);
  }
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
