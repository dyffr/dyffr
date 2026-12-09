import {
  constants,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  type BaselineEntry,
  type BaselineStore,
  type IntentFinalizeUpdate,
  type IntentRecord,
  type IntentStore,
  type ProtocolVersion,
  type ScopeMetadata,
  type StoreBundle,
  StoreError,
  encodeUtf8,
  findUniquePrefixHit,
  isJsonArray,
  isJsonObject,
  parseJsonValue,
} from "@dyffr/contracts";
import type { FileLockHandle, FsStoreOptions } from "./store.types";

interface FsStoreDeps {
  readonly encodeBin: (entry: BaselineEntry) => Uint8Array;
  readonly decodeBin: (bytes: Uint8Array, scope: string, expectedStateOrPrefix?: string) => BaselineEntry;
  readonly encodeIntent: (record: IntentRecord) => Uint8Array;
  readonly decodeIntent: (bytes: Uint8Array) => IntentRecord;
  readonly createCrypto: (binName: string, stateHome?: string) => StoreBundle["crypto"];
  readonly tryLock: (lockPath: string) => FileLockHandle | null;
  readonly unlock: (handle: FileLockHandle) => void;
}

const SAFE_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;

function assertSafeId(value: string, label: string): string {
  if (!SAFE_SEGMENT_RE.test(value) || value === "." || value === "..") {
    throw new StoreError("IO_ERROR", `Unsafe ${label} path component "${value}"`);
  }
  return value;
}

function writeAtomic(targetPath: string, bytes: Uint8Array): void {
  mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 });
  const tmpPath = `${targetPath}.tmp.${String(process.pid)}.${crypto.randomUUID().slice(0, 8)}`;
  const fd = openSync(tmpPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
  try {
    writeSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(tmpPath, targetPath);
}

function writeExclusive(targetPath: string, bytes: Uint8Array): boolean {
  mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 });
  try {
    const fd = openSync(targetPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
    try {
      writeSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    return true;
  } catch {
    return false;
  }
}

function listDirNames(dirPath: string): readonly string[] {
  if (!existsSync(dirPath)) return [];
  return readdirSync(dirPath, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
}

export function parseScopeMetaTextCore(text: string): ScopeMetadata | null {
  const parsed = parseJsonValue(text);
  if (parsed === null || !isJsonObject(parsed)) return null;
  const scope = parsed["scope"];
  const command = parsed["command"];
  const filters = parsed["canonical_filters"];
  const authz = parsed["authz_identity"];
  const schemaHash = parsed["schema_hash"];
  if (
    typeof scope !== "string" ||
    typeof command !== "string" ||
    filters === undefined ||
    typeof authz !== "string" ||
    typeof schemaHash !== "string"
  ) {
    return null;
  }
  const rawKnown = parsed["known_fields"];
  let knownFields: Readonly<Record<string, readonly string[]>> | undefined;
  if (rawKnown !== undefined && isJsonObject(rawKnown)) {
    const entries: [string, readonly string[]][] = [];
    for (const [k, v] of Object.entries(rawKnown)) {
      if (isJsonArray(v)) entries.push([k, v.filter((x): x is string => typeof x === "string")]);
    }
    knownFields = Object.fromEntries(entries);
  }
  return { scope, command, canonical_filters: filters, authz_identity: authz, schema_hash: schemaHash, known_fields: knownFields };
}

function sweepBinFiles(statesDir: string, maxBytes: number, ttlMs: number): number {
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

export function resolveCacheRootCore(binName: string, cacheDir?: string): string {
  const base = cacheDir ?? process.env["XDG_CACHE_HOME"] ?? join(homedir(), ".cache");
  return join(base, assertSafeId(binName, "binName"), "dyffr");
}

function createBaselinesStore(root: string, deps: FsStoreDeps): BaselineStore {
  const statesDir = join(root, "states");
  const resolveScopeDir = (ver: ProtocolVersion, scopeOrPrefix: string): string | null => {
    const verDir = join(statesDir, String(ver));
    const hit = findUniquePrefixHit(listDirNames(verDir), scopeOrPrefix);
    return hit === "miss" || hit === "ambiguous" ? null : hit;
  };
  return {
    getBaseline: async (ver, scopeOrPrefix, stateOrPrefix) => {
      const scope = resolveScopeDir(ver, scopeOrPrefix);
      if (scope === null) return null;
      const scopePath = join(statesDir, String(ver), scope);
      const stems = readdirSync(scopePath)
        .filter((f) => f.endsWith(".bin"))
        .map((f) => f.slice(0, -4));
      const stateHit = findUniquePrefixHit(stems, stateOrPrefix);
      if (stateHit === "miss" || stateHit === "ambiguous") return null;
      const binPath = join(scopePath, `${stateHit}.bin`);
      try {
        const entry = deps.decodeBin(readFileSync(binPath), scope, stateHit);
        const now = new Date();
        utimesSync(binPath, now, now);
        return entry;
      } catch {
        try {
          unlinkSync(binPath);
        } catch {
          return null;
        }
        return null;
      }
    },
    putBaseline: async (entry) => {
      const scope = assertSafeId(entry.scope, "scope");
      const state = assertSafeId(entry.stateDigest, "stateDigest");
      writeAtomic(join(statesDir, String(entry.protocolVer), scope, `${state}.bin`), deps.encodeBin(entry));
    },
    getScopeMeta: async (ver, scopeOrPrefix) => {
      const scope = resolveScopeDir(ver, scopeOrPrefix);
      if (scope === null) return null;
      const metaPath = join(statesDir, String(ver), scope, "scope.json");
      return existsSync(metaPath) ? parseScopeMetaTextCore(readFileSync(metaPath, "utf8")) : null;
    },
    putScopeMeta: async (ver, scope, meta) => {
      const safeScope = assertSafeId(scope, "scope");
      writeAtomic(join(statesDir, String(ver), safeScope, "scope.json"), encodeUtf8(JSON.stringify(meta)));
    },
    sweep: async (maxBytes, ttlMs) => {
      const lock = deps.tryLock(join(root, ".sweep.lock"));
      if (lock === null) return 0;
      try {
        return sweepBinFiles(statesDir, maxBytes, ttlMs);
      } finally {
        deps.unlock(lock);
      }
    },
  };
}

function createIntentsStore(root: string, deps: FsStoreDeps): IntentStore {
  const intentPath = (ver: ProtocolVersion, scope: string, opId: string): string =>
    join(root, "intents", String(ver), assertSafeId(scope, "scope"), `${assertSafeId(opId, "opId")}.bin`);
  return {
    getIntent: async (ver, scope, opId) => {
      const target = intentPath(ver, scope, opId);
      if (!existsSync(target)) return null;
      return deps.decodeIntent(readFileSync(target));
    },
    putIntentPending: async (record) =>
      writeExclusive(intentPath(record.protocolVer, record.scope, record.opId), deps.encodeIntent(record)),
    finalizeIntent: async (ver, scope, opId, update: IntentFinalizeUpdate) => {
      const target = intentPath(ver, scope, opId);
      if (!existsSync(target)) return;
      const current = deps.decodeIntent(readFileSync(target));
      const updated: IntentRecord = { ...current, ...update };
      writeAtomic(target, deps.encodeIntent(updated));
    },
  };
}

export function createFsStoreCore(options: FsStoreOptions, deps: FsStoreDeps): StoreBundle {
  const root = resolveCacheRootCore(options.binName, options.cacheDir);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  return {
    baselines: createBaselinesStore(root, deps),
    intents: createIntentsStore(root, deps),
    crypto: options.crypto ?? deps.createCrypto(options.binName, options.stateDir),
  };
}
