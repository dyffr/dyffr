import { constants, chmodSync, closeSync, existsSync, futimesSync, mkdirSync, openSync, readFileSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  type BaselineEntry,
  type BaselineStore,
  type IntentFinalizeUpdate,
  type IntentRecord,
  type IntentStore,
  type JsonValue,
  type ProtocolVersion,
  type ScopeMetadata,
  type StoreBundle,
  StoreError,
  assertSafeId,
  encodeUtf8,
  findUniquePrefixHit,
  isJsonArray,
  isJsonObject,
  parseJsonValue,
} from "@dyffr/contracts";
import { listDirNames, readStems, sweepBinFiles, writeAtomic, writeExclusive } from "./fs.io.core";
import type { FileLockHandle, FsStoreOptions } from "./store.types";

interface FsStoreDeps {
  readonly encodeBin: (entry: BaselineEntry) => Uint8Array;
  readonly decodeBin: (bytes: Uint8Array, scope: string, expectedStateOrPrefix?: string) => BaselineEntry;
  readonly decodeVerified: (
    bytes: Uint8Array,
    scope: string,
    state: string,
    onCorrupt: () => Promise<void> | void,
  ) => Promise<BaselineEntry | null>;
  readonly encodeIntent: (record: IntentRecord) => Uint8Array;
  readonly decodeIntent: (bytes: Uint8Array) => IntentRecord;
  readonly createCrypto: (binName: string, stateHome?: string) => StoreBundle["crypto"];
  readonly acquireLock: (lockPath: string) => FileLockHandle;
  readonly tryLock: (lockPath: string) => FileLockHandle | null;
  readonly unlock: (handle: FileLockHandle) => void;
}

function parseStringArrayMap(rawMap: JsonValue | undefined): Readonly<Record<string, readonly string[]>> | undefined {
  if (rawMap === undefined || !isJsonObject(rawMap)) return undefined;
  const entries: [string, readonly string[]][] = [];
  for (const [k, v] of Object.entries(rawMap)) {
    if (isJsonArray(v)) entries.push([k, v.filter((x): x is string => typeof x === "string")]);
  }
  return Object.fromEntries(entries);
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
  return {
    scope,
    command,
    canonical_filters: filters,
    authz_identity: authz,
    schema_hash: schemaHash,
    known_fields: parseStringArrayMap(parsed["known_fields"]),
    issued_views: parseStringArrayMap(parsed["issued_views"]),
  };
}

export function resolveCacheRootCore(binName: string, cacheDir?: string): string {
  const base = cacheDir ?? process.env["XDG_CACHE_HOME"] ?? join(homedir(), ".cache");
  return join(base, assertSafeId(binName, "binName"), "dyffr");
}

function createBaselinesStore(root: string, options: FsStoreOptions, deps: FsStoreDeps): BaselineStore {
  const statesDir = join(root, "states");
  const resolveScopeDir = (ver: ProtocolVersion, scopeOrPrefix: string): string | null => {
    const verDir = join(statesDir, String(ver));
    const hit = findUniquePrefixHit(listDirNames(verDir), scopeOrPrefix);
    return hit === "miss" || hit === "ambiguous" ? null : hit;
  };
  const runSweep = (maxBytes: number, ttlMs: number): number => {
    const lock = deps.tryLock(join(root, ".sweep.lock"));
    if (lock === null) return 0;
    try {
      return sweepBinFiles(statesDir, maxBytes, ttlMs);
    } finally {
      deps.unlock(lock);
    }
  };
  return {
    getBaseline: async (ver, scopeOrPrefix, stateOrPrefix) => {
      const scope = resolveScopeDir(ver, scopeOrPrefix);
      if (scope === null) return null;
      const scopePath = join(statesDir, String(ver), scope);
      const stateHit = findUniquePrefixHit(readStems(scopePath), stateOrPrefix);
      if (stateHit === "miss" || stateHit === "ambiguous") return null;
      const binPath = join(scopePath, `${stateHit}.bin`);
      try {
        const fd = openSync(binPath, constants.O_RDONLY);
        let bytes: Uint8Array;
        try {
          bytes = readFileSync(fd);
          const now = new Date();
          futimesSync(fd, now, now);
        } finally {
          closeSync(fd);
        }
        return await deps.decodeVerified(bytes, scope, stateHit, () => unlinkSync(binPath));
      } catch {
        return null;
      }
    },
    putBaseline: async (entry) => {
      const scope = assertSafeId(entry.scope, "scope");
      const state = assertSafeId(entry.stateDigest, "stateDigest");
      writeAtomic(
        join(statesDir, String(entry.protocolVer), scope, `${state}.bin`),
        deps.encodeBin({ ...entry, createdAtMs: entry.createdAtMs ?? Date.now() }),
      );
      if (options.maxBytes !== undefined || options.ttlMs !== undefined) {
        runSweep(options.maxBytes ?? Number.MAX_SAFE_INTEGER, options.ttlMs ?? 0);
      }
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
    sweep: async (maxBytes, ttlMs) => runSweep(maxBytes, ttlMs),
  };
}

function createIntentsStore(root: string, deps: FsStoreDeps): IntentStore {
  const intentPath = (ver: ProtocolVersion, scope: string, opId: string): string =>
    join(root, "intents", String(ver), assertSafeId(scope, "scope"), `${assertSafeId(opId, "opId")}.bin`);
  return {
    getIntent: async (ver, scope, opId) => {
      const target = intentPath(ver, scope, opId);
      if (!existsSync(target)) return null;
      let record: ReturnType<typeof deps.decodeIntent>;
      try {
        record = deps.decodeIntent(readFileSync(target));
      } catch (err) {
        if (err instanceof StoreError && err.code === "CORRUPT_RECORD" && err.message === "Unsupported DYFR intent version") return null;
        throw err;
      }
      if (record.protocolVer !== ver) return null;
      if (record.scope !== scope || record.opId !== opId) {
        throw new StoreError("CORRUPT_RECORD", `DYFR intent metadata mismatch for opId "${opId}"`);
      }
      return record;
    },
    putIntentPending: async (record) =>
      writeExclusive(intentPath(record.protocolVer, record.scope, record.opId), deps.encodeIntent(record)),
    finalizeIntent: async (ver, scope, opId, update: IntentFinalizeUpdate) => {
      const target = intentPath(ver, scope, opId);
      if (!existsSync(target)) return;
      const lock = deps.acquireLock(`${target}.lock`);
      try {
        const current = deps.decodeIntent(readFileSync(target));
        if (current.status === "COMMITTED" || current.status === "ABORTED") return;
        const updated: IntentRecord = { ...current, ...update };
        writeAtomic(target, deps.encodeIntent(updated));
      } finally {
        deps.unlock(lock);
      }
    },
  };
}

export function createFsStoreCore(options: FsStoreOptions, deps: FsStoreDeps): StoreBundle {
  const root = resolveCacheRootCore(options.binName, options.cacheDir);
  mkdirSync(root, { recursive: true, mode: 0o700 });
  chmodSync(root, 0o700);
  return {
    baselines: createBaselinesStore(root, options, deps),
    intents: createIntentsStore(root, deps),
    crypto: options.crypto ?? deps.createCrypto(options.binName, options.stateDir),
  };
}
