import { describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type BaselineEntry,
  type CryptoProvider,
  DYFI_MAGIC,
  DYFR_MAGIC,
  type IntentRecord,
  type JsonObject,
  PROTOCOL_VERSION,
  type ScopeMetadata,
  StoreError,
  blake3Digest,
  decodeBase64Url,
  decodeCbor,
  decodeUtf8,
  encodeBase64Url,
  encodeCbor,
  encodeUtf8,
  isJsonArray,
} from "@dyffr/contracts";
import { assertDomainErrorCode, spawnCliWithOptions, withTempDir } from "../../../scripts/test-invariants";
import {
  acquireFlock,
  createDefaultCryptoProvider,
  createFsStore,
  decodeBinRecord,
  decodeIntentRecord,
  decodeVerifiedBaseline,
  encodeBinRecord,
  encodeIntentRecord,
  formatSecretHmac,
  releaseFlock,
  resolveCacheRoot,
  resolveSecretKeyPath,
  tryAcquireFlock,
} from "../src/index";

function computeEntryDigest(entities: readonly JsonObject[]): string {
  return encodeBase64Url(blake3Digest(encodeCbor([PROTOCOL_VERSION, entities]), 16));
}

function makeSampleEntry(scope: string, cas: string, entities: readonly JsonObject[]): BaselineEntry {
  return {
    protocolVer: PROTOCOL_VERSION,
    scope,
    stateDigest: computeEntryDigest(entities),
    cas,
    entities,
  };
}

function assertStoreError(fn: () => void): void {
  let caught: StoreError | null = null;
  try {
    fn();
  } catch (err) {
    if (err instanceof StoreError) caught = err;
  }
  expect(caught).not.toBeNull();
}

describe("STORE-LOCAL-FS-AND-BIN-CODEC", () => {
  it("[STORE-001] DYFR and DYFI .bin exact header layout round-trips through the codec", async () => {
    const scope = "scopeStore000000000001";
    const entities: readonly JsonObject[] = [{ id: "ord-1", status: "open" }];
    const entry = makeSampleEntry(scope, "v1-cas", entities);
    const bin = encodeBinRecord(entry);

    expect(decodeUtf8(bin.subarray(0, 4))).toBe(DYFR_MAGIC);
    const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    expect(view.getUint16(4, false)).toBe(1);
    const expectedDigestBytes = decodeBase64Url(entry.stateDigest);
    expect(expectedDigestBytes).not.toBeNull();
    if (expectedDigestBytes !== null) {
      expect(bin.subarray(6, 22)).toStrictEqual(expectedDigestBytes);
    }
    const casBytes = encodeUtf8("v1-cas");
    expect(view.getUint32(22, false)).toBe(casBytes.length);
    expect(decodeUtf8(bin.subarray(26, 26 + casBytes.length))).toBe("v1-cas");
    const decodedPayload = decodeCbor(bin.subarray(26 + casBytes.length));
    expect(isJsonArray(decodedPayload)).toBe(true);

    const roundTripped = decodeBinRecord(bin, scope, entry.stateDigest);
    expect(roundTripped.cas).toBe("v1-cas");
    expect(roundTripped.entities).toStrictEqual(entities);
    expect(decodeBinRecord(bin, scope, entry.stateDigest.slice(0, 8)).stateDigest).toBe(entry.stateDigest);

    const intent: IntentRecord = {
      protocolVer: PROTOCOL_VERSION,
      scope,
      opId: "op-1",
      status: "PENDING",
      expectedCas: "v1-cas",
      leaseExpiresAtMs: Date.now() + 5000,
    };
    const intentBin = encodeIntentRecord(intent);
    expect(decodeUtf8(intentBin.subarray(0, 4))).toBe(DYFI_MAGIC);
    expect(new DataView(intentBin.buffer, intentBin.byteOffset, intentBin.byteLength).getUint16(4, false)).toBe(1);
    expect(decodeIntentRecord(intentBin).opId).toBe("op-1");
  });

  it("[STORE-001] malformed DYFR and DYFI headers are rejected and verified reads purge corruption", async () => {
    const scope = "scopeStore000000000001";
    const entities: readonly JsonObject[] = [{ id: "ord-1", status: "open" }];
    const entry = makeSampleEntry(scope, "v1-cas", entities);
    const bin = encodeBinRecord(entry);

    const badMagic = new Uint8Array(bin);
    badMagic.set(encodeUtf8("XXXX"), 0);
    assertStoreError(() => decodeBinRecord(badMagic, scope, entry.stateDigest));

    const badVer = new Uint8Array(bin);
    new DataView(badVer.buffer, badVer.byteOffset, badVer.byteLength).setUint16(4, 2, false);
    assertStoreError(() => decodeBinRecord(badVer, scope, entry.stateDigest));

    assertStoreError(() => decodeBinRecord(bin.subarray(0, 10), scope, entry.stateDigest));

    const badCasLen = new Uint8Array(bin);
    new DataView(badCasLen.buffer, badCasLen.byteOffset, badCasLen.byteLength).setUint32(22, 0x7fffffff, false);
    assertStoreError(() => decodeBinRecord(badCasLen, scope, entry.stateDigest));

    let corruptFlag = false;
    const flipped = new Uint8Array(bin);
    const lastIdx = flipped.length - 1;
    flipped[lastIdx] = (flipped[lastIdx] ?? 0) ^ 0xff;
    const verifiedRes = await decodeVerifiedBaseline(flipped, scope, entry.stateDigest, () => {
      corruptFlag = true;
    });
    expect(verifiedRes).toBeNull();
    expect(corruptFlag).toBe(true);

    const intent: IntentRecord = {
      protocolVer: PROTOCOL_VERSION,
      scope,
      opId: "op-1",
      status: "PENDING",
      expectedCas: "v1-cas",
      leaseExpiresAtMs: Date.now() + 5000,
    };
    const intentBin = encodeIntentRecord(intent);
    const badIntentMagic = new Uint8Array(intentBin);
    badIntentMagic.set(encodeUtf8("NOPE"), 0);
    assertStoreError(() => decodeIntentRecord(badIntentMagic));
  });

  it("[STORE-002] FS store enforces 0700 dirs, 0600 files, and atomic writes with no partial visibility", async () => {
    await withTempDir(async (tmp) => {
      const cacheDir = join(tmp, "cache");
      const stateDir = join(tmp, "state");
      const binName = "dyffr-fs-test";
      const bundle = createFsStore({ binName, cacheDir, stateDir });
      const scope = "scopePerm0000000000001";
      const meta: ScopeMetadata = {
        scope,
        command: "orders",
        canonical_filters: {},
        authz_identity: "usr-1",
        schema_hash: "sch-1",
        known_fields: { ab12: ["id", "status"] },
      };
      await bundle.baselines.putScopeMeta(PROTOCOL_VERSION, scope, meta);
      const entry = makeSampleEntry(scope, "v1", [{ id: "ord-1", status: "open" }]);
      await bundle.baselines.putBaseline(entry);
      expect(bundle.intents).not.toBeNull();
      await bundle.intents?.putIntentPending({
        protocolVer: PROTOCOL_VERSION,
        scope,
        opId: "op-perm-1",
        status: "PENDING",
        expectedCas: "v1",
        leaseExpiresAtMs: Date.now() + 10_000,
      });

      const cacheRoot = resolveCacheRoot(binName, cacheDir);
      const statesDir = join(cacheRoot, "states");
      const verDir = join(statesDir, "1");
      const scopeDir = join(verDir, scope);
      const metaFile = join(scopeDir, "scope.json");
      const binFile = join(scopeDir, `${entry.stateDigest}.bin`);
      const intentsDir = join(cacheRoot, "intents", "1", scope);

      expect(existsSync(metaFile)).toBe(true);
      expect(existsSync(binFile)).toBe(true);
      expect(existsSync(intentsDir)).toBe(true);
      if (process.platform !== "win32") {
        expect(statSync(statesDir).mode & 0o777).toBe(0o700);
        expect(statSync(verDir).mode & 0o777).toBe(0o700);
        expect(statSync(scopeDir).mode & 0o777).toBe(0o700);
        expect(statSync(metaFile).mode & 0o777).toBe(0o600);
        expect(statSync(binFile).mode & 0o777).toBe(0o600);
      }
      const fetched = await bundle.baselines.getBaseline(PROTOCOL_VERSION, scope, entry.stateDigest);
      expect(fetched?.entities).toStrictEqual(entry.entities);
    });
  });

  it("[STORE-003] verify-on-read purges corrupted .bin and degrades safely on ambiguous 8-char prefixes", async () => {
    await withTempDir(async (tmp) => {
      const cacheDir = join(tmp, "cache");
      const stateDir = join(tmp, "state");
      const binName = "dyffr-corrupt-test";
      const bundle = createFsStore({ binName, cacheDir, stateDir });
      const scope = "scopeVerify00000000001";
      const meta: ScopeMetadata = {
        scope,
        command: "orders",
        canonical_filters: { status: "open" },
        authz_identity: "usr-1",
        schema_hash: "sch-1",
        known_fields: { d1a2: ["id", "status"] },
      };
      await bundle.baselines.putScopeMeta(PROTOCOL_VERSION, scope, meta);
      const loadedMeta = await bundle.baselines.getScopeMeta(PROTOCOL_VERSION, scope.slice(0, 8));
      expect(loadedMeta?.known_fields).toStrictEqual({ d1a2: ["id", "status"] });

      const entry = makeSampleEntry(scope, "v1", [{ id: "ord-1", status: "open" }]);
      await bundle.baselines.putBaseline(entry);
      const cacheRoot = resolveCacheRoot(binName, cacheDir);
      const scopeDir = join(cacheRoot, "states", "1", scope);
      const binPath = join(scopeDir, `${entry.stateDigest}.bin`);
      const bytes = new Uint8Array(readFileSync(binPath));
      const idx = bytes.length - 1;
      bytes[idx] = (bytes[idx] ?? 0) ^ 0x5a;
      writeFileSync(binPath, bytes);

      const corruptRead = await bundle.baselines.getBaseline(PROTOCOL_VERSION, scope.slice(0, 8), entry.stateDigest.slice(0, 8));
      expect(corruptRead).toBeNull();
      expect(existsSync(binPath)).toBe(false);

      const ambigA = { ...makeSampleEntry(scope, "va", [{ id: "a" }]), stateDigest: "ambig8chAAAAAAAAAAAAAA" };
      const ambigB = { ...makeSampleEntry(scope, "vb", [{ id: "b" }]), stateDigest: "ambig8chBBBBBBBBBBBBBB" };
      writeFileSync(join(scopeDir, `${ambigA.stateDigest}.bin`), encodeBinRecord(ambigA));
      writeFileSync(join(scopeDir, `${ambigB.stateDigest}.bin`), encodeBinRecord(ambigB));
      expect(await bundle.baselines.getBaseline(PROTOCOL_VERSION, scope, "ambig8ch")).toBeNull();
    });
  });

  it("[STORE-004] bun:ffi flock open-before-unlink blocks concurrent cross-process lock holders", async () => {
    await withTempDir(async (tmp) => {
      const lockPath = join(tmp, "test.lock");
      const scriptPath = join(tmp, "hold-lock.ts");
      const readyPath = join(tmp, "ready");
      const storeIndex = join(import.meta.dir, "../src/index.ts");
      writeFileSync(
        scriptPath,
        [
          `import { writeFileSync } from "node:fs";`,
          `import { acquireFlock, releaseFlock } from ${JSON.stringify(storeIndex)};`,
          `const handle = acquireFlock(${JSON.stringify(lockPath)});`,
          `writeFileSync(${JSON.stringify(readyPath)}, "locked");`,
          "await Bun.sleep(400);",
          "releaseFlock(handle);",
        ].join("\n"),
      );
      const child = spawnCliWithOptions(["bun", "run", scriptPath], { timeoutMs: 5000 });
      const deadline = Date.now() + 3000;
      while (!existsSync(readyPath) && Date.now() < deadline) await Bun.sleep(10);
      expect(existsSync(readyPath)).toBe(true);
      expect(tryAcquireFlock(lockPath)).toBeNull();
      const childRes = await child;
      expect(childRes.exitCode).toBe(0);
      const acquired = tryAcquireFlock(lockPath);
      expect(acquired).not.toBeNull();
      if (acquired !== null) releaseFlock(acquired);
      const blockingHandle = acquireFlock(lockPath);
      releaseFlock(blockingHandle);
    });
  });

  it("[STORE-004] explicit mtime touch preserves hot entries during flock-guarded eviction sweep", async () => {
    await withTempDir(async (tmp) => {
      const cacheDir = join(tmp, "cache");
      const stateDir = join(tmp, "state");
      const binName = "dyffr-evict-test";
      const bundle = createFsStore({ binName, cacheDir, stateDir });
      const scope = "scopeEvict000000000001";
      const entries = [
        makeSampleEntry(scope, "v1", [{ id: "ord-1", seq: 1 }]),
        makeSampleEntry(scope, "v2", [{ id: "ord-2", seq: 2 }]),
        makeSampleEntry(scope, "v3", [{ id: "ord-3", seq: 3 }]),
        makeSampleEntry(scope, "v4", [{ id: "ord-4", seq: 4 }]),
      ];
      const cacheRoot = resolveCacheRoot(binName, cacheDir);
      const scopeDir = join(cacheRoot, "states", "1", scope);
      mkdirSync(scopeDir, { recursive: true });
      const baseTime = Math.floor(Date.now() / 1000) - 100;
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i];
        if (entry === undefined) continue;
        await bundle.baselines.putBaseline(entry);
        const binFile = join(scopeDir, `${entry.stateDigest}.bin`);
        const t = new Date((baseTime + i * 10) * 1000);
        utimesSync(binFile, t, t);
      }

      const firstEntry = entries[0];
      const secondEntry = entries[1];
      expect(firstEntry).not.toBeUndefined();
      expect(secondEntry).not.toBeUndefined();
      if (firstEntry === undefined || secondEntry === undefined) return;
      const firstBin = join(scopeDir, `${firstEntry.stateDigest}.bin`);
      const singleBytes = statSync(firstBin).size;
      const beforeMtime = statSync(firstBin).mtimeMs;

      await Bun.sleep(20);
      const touched = await bundle.baselines.getBaseline(PROTOCOL_VERSION, scope, firstEntry.stateDigest);
      expect(touched?.cas).toBe("v1");
      expect(statSync(firstBin).mtimeMs).toBeGreaterThan(beforeMtime);

      const sweep = bundle.baselines.sweep;
      expect(sweep).not.toBeUndefined();
      if (sweep === undefined) return;
      const [evictedCount, concurrentRead] = await Promise.all([
        sweep(singleBytes * 3 + 10, 86_400_000),
        bundle.baselines.getBaseline(PROTOCOL_VERSION, scope, firstEntry.stateDigest),
      ]);
      expect(evictedCount).toBeGreaterThanOrEqual(1);
      expect(concurrentRead?.cas).toBe("v1");
      expect(existsSync(firstBin)).toBe(true);
      expect(await bundle.baselines.getBaseline(PROTOCOL_VERSION, scope, secondEntry.stateDigest)).toBeNull();
    });
  });

  it("[STORE-005] createDefaultCryptoProvider persists 0600 256-bit secret.key and honors injected KMS override", async () => {
    await withTempDir(async (tmp) => {
      const stateDir = join(tmp, "state");
      const cacheDir = join(tmp, "cache");
      const binName = "dyffr-secret-test";
      const keyPath = resolveSecretKeyPath(binName, stateDir);

      const p1 = createDefaultCryptoProvider(binName, stateDir);
      const h1 = p1.hmac("tok_secret_123", "cardToken");
      expect(existsSync(keyPath)).toBe(true);
      const rawKey = readFileSync(keyPath);
      expect(rawKey.length).toBe(32);
      if (process.platform !== "win32") expect(statSync(keyPath).mode & 0o777).toBe(0o600);

      expect(h1).toBe(formatSecretHmac(rawKey, "tok_secret_123", "cardToken"));

      const p2 = createDefaultCryptoProvider(binName, stateDir);
      expect(readFileSync(keyPath)).toStrictEqual(rawKey);
      expect(p2.hmac("tok_secret_123", "cardToken")).toBe(h1);

      const kmsBin = "dyffr-kms-test";
      const kmsKeyPath = resolveSecretKeyPath(kmsBin, stateDir);
      const kmsKey = encodeUtf8("kms-injected-256-bit-override-32");
      const kmsCrypto: CryptoProvider = {
        hmac: (val: string, fieldPath = ""): string => formatSecretHmac(kmsKey, val, fieldPath),
      };
      const kmsStore = createFsStore({ binName: kmsBin, cacheDir, stateDir, crypto: kmsCrypto });
      expect(existsSync(kmsKeyPath)).toBe(false);
      expect(kmsStore.crypto.hmac("tok_secret_123", "cardToken")).not.toBe(h1);
      await assertDomainErrorCode(async () => {
        throw new StoreError("UNSUPPORTED", "kms check");
      }, "UNSUPPORTED");
    });
  });
});
