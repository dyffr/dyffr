import {
  constants,
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { StoreError } from "@dyffr/contracts";

export function writeAtomic(targetPath: string, bytes: Uint8Array): void {
  mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 });
  const tmpPath = `${targetPath}.tmp.${String(process.pid)}.${crypto.randomUUID().slice(0, 8)}`;
  const fd = openSync(tmpPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  try {
    writeSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  chmodSync(tmpPath, 0o600);
  renameSync(tmpPath, targetPath);
}

export function writeExclusive(targetPath: string, bytes: Uint8Array): boolean {
  mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 });
  try {
    const fd = openSync(targetPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
    try {
      writeSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    chmodSync(targetPath, 0o600);
    return true;
  } catch {
    if (existsSync(targetPath)) return false;
    throw new StoreError("IO_ERROR", `Failed exclusive write to "${targetPath}"`);
  }
}

export function listDirNames(dirPath: string): readonly string[] {
  if (!existsSync(dirPath)) return [];
  return readdirSync(dirPath, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
}

export function readStems(scopePath: string): readonly string[] {
  try {
    return readdirSync(scopePath)
      .filter((f) => f.endsWith(".bin"))
      .map((f) => f.slice(0, -4));
  } catch {
    return [];
  }
}

export function sweepBinFiles(statesDir: string, maxBytes: number, ttlMs: number): number {
  if (!existsSync(statesDir)) return 0;
  const now = Date.now();
  const survivors: { readonly path: string; readonly size: number; readonly mtimeMs: number }[] = [];
  let deleted = 0;
  let totalBytes = 0;
  for (const verDir of listDirNames(statesDir)) {
    const verPath = join(statesDir, verDir);
    for (const scopeDir of listDirNames(verPath)) {
      const scopePath = join(verPath, scopeDir);
      for (const file of readdirSync(scopePath)) {
        if (!file.endsWith(".bin")) continue;
        const full = join(scopePath, file);
        const st = statSync(full);
        if (ttlMs > 0 && now - st.mtimeMs > ttlMs) {
          unlinkSync(full);
          deleted++;
          continue;
        }
        totalBytes += st.size;
        survivors.push({ path: full, size: st.size, mtimeMs: st.mtimeMs });
      }
    }
  }
  const oldestFirst = survivors.toSorted((a, b) => a.mtimeMs - b.mtimeMs);
  for (const item of oldestFirst) {
    if (totalBytes <= maxBytes) break;
    unlinkSync(item.path);
    totalBytes -= item.size;
    deleted++;
  }
  return deleted;
}
