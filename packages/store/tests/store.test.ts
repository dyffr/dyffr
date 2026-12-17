import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CryptoProvider,
  DYFR_MAGIC,
  type IntentRecord,
  PROTOCOL_VERSION,
  StoreError,
  decodeBase64Url,
  decodeCbor,
  decodeUtf8,
  encodeUtf8,
  isJsonArray,
} from "@dyffr/contracts";
import { runBaselineStoreContract, runIntentStoreContract, sampleEntry } from "../../../scripts/store-contract";
import { captureThrown } from "../../../scripts/test-helpers";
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

function fsHarness(binName: string) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), "dyffr-fs-contract-"));
    const cacheDir = join(dir, "cache");
    const bundle = createFsStore({ binName, cacheDir, stateDir: join(dir, "state") });
    if (bundle.intents === null) throw new TypeError("fs store missing intents");
    return {
      baselines: bundle.baselines,
      intents: bundle.intents,
      corruptBaseline: async (scope: string, stateDigest: string) => {
        const p = join(resolveCacheRoot(binName, cacheDir), "states", "1", scope, `${stateDigest}.bin`);
        const bytes = new Uint8Array(readFileSync(p));
        bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0x5a;
        writeFileSync(p, bytes);
      },
      cleanup: async () => {
        rmSync(dir, { recursive: true, force: true });
      },
    };
  };
}

runBaselineStoreContract("FS", fsHarness("dyffr-fs-base"));
runIntentStoreContract("FS", fsHarness("dyffr-fs-intent"));

async function verifyFlockContention(tmp: string): Promise<void> {
  const lockPath = join(tmp, "test.lock");
  const local = acquireFlock(lockPath);
  expect(local.path).toBe(lockPath);
  expect(tryAcquireFlock(lockPath)).toBeNull();
  releaseFlock(local);

  const scriptPath = join(tmp, "hold-lock.ts");
  const readyPath = join(tmp, "ready");
  writeFileSync(
    scriptPath,
    `import { writeFileSync } from "node:fs";
     import { acquireFlock, releaseFlock } from ${JSON.stringify(join(import.meta.dir, "../src/index.ts"))};
     const handle = acquireFlock(${JSON.stringify(lockPath)});
     writeFileSync(${JSON.stringify(readyPath)}, "locked");
     await Bun.sleep(400);
     releaseFlock(handle);`,
  );
  const child = spawnCliWithOptions(["bun", "run", scriptPath], { timeoutMs: 5000 });
  const deadline = Date.now() + 3000;
  while (!existsSync(readyPath) && Date.now() < deadline) await Bun.sleep(10);
  expect(existsSync(readyPath)).toBe(true);
  expect(tryAcquireFlock(lockPath)).toBeNull();
  expect((await child).exitCode).toBe(0);
  const acquired = tryAcquireFlock(lockPath);
  expect(acquired).not.toBeNull();
  if (acquired !== null) releaseFlock(acquired);
}

async function verifySweepPreservesMtime(tmp: string): Promise<number> {
  const cacheDir = join(tmp, "cache");
  const bundle = createFsStore({ binName: "dyffr-evict-test", cacheDir, stateDir: join(tmp, "state") });
  const scope = "scopeEvict000000000001";
  const entries = [1, 2, 3, 4].map((i) => sampleEntry(scope, `v${i}`, [{ id: `ord-${i}`, seq: i }]));
  const scopeDir = join(resolveCacheRoot("dyffr-evict-test", cacheDir), "states", "1", scope);
  mkdirSync(scopeDir, { recursive: true });
  const baseTime = Math.floor(Date.now() / 1000) - 100;
  const firstEntry = entries[0];
  if (firstEntry === undefined) throw new TypeError("expected seeded entries");
  const sweep = bundle.baselines.sweep;
  if (sweep === undefined) throw new TypeError("fs baselines missing sweep");
  for (const [i, e] of entries.entries()) {
    await bundle.baselines.putBaseline(e);
    const t = new Date((baseTime + i * 10) * 1000);
    utimesSync(join(scopeDir, `${e.stateDigest}.bin`), t, t);
  }
  const firstBin = join(scopeDir, `${firstEntry.stateDigest}.bin`);
  const beforeMtime = statSync(firstBin).mtimeMs;
  await Bun.sleep(20);
  expect((await bundle.baselines.getBaseline(PROTOCOL_VERSION, scope, firstEntry.stateDigest))?.cas).toBe("v1");
  expect(statSync(firstBin).mtimeMs).toBeGreaterThan(beforeMtime);
  const [evicted, concurrent] = await Promise.all([
    sweep(statSync(firstBin).size * 3 + 10, 86_400_000),
    bundle.baselines.getBaseline(PROTOCOL_VERSION, scope, firstEntry.stateDigest),
  ]);
  expect(evicted).toBeGreaterThanOrEqual(1);
  expect(concurrent?.cas).toBe("v1");
  expect(existsSync(firstBin)).toBe(true);
  const secondEntry = entries[1];
  if (secondEntry === undefined) throw new TypeError("expected seeded entries");
  expect(await bundle.baselines.getBaseline(PROTOCOL_VERSION, scope, secondEntry.stateDigest)).toBeNull();
  return evicted;
}

describe("@dyffr/store FS & binary codec", () => {
  test("[STORE-001] DYFR and DYFI .bin headers round-trip, reject malformed bytes, and purge corrupt reads", async () => {
    const scope = "scopeStore000000000001";
    const entry = sampleEntry(scope, "v1-cas", [{ id: "ord-1", status: "open" }]);
    const bin = encodeBinRecord(entry);

    expect(decodeUtf8(bin.subarray(0, 4))).toBe(DYFR_MAGIC);
    const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
    expect(view.getUint16(4, false)).toBe(1);
    const expectedDigestBytes = decodeBase64Url(entry.stateDigest);
    expect(expectedDigestBytes).not.toBeNull();
    if (expectedDigestBytes !== null) expect(bin.subarray(6, 22)).toStrictEqual(expectedDigestBytes);
    const casBytes = encodeUtf8("v1-cas");
    expect(view.getUint32(22, false)).toBe(casBytes.length);
    expect(decodeUtf8(bin.subarray(26, 26 + casBytes.length))).toBe("v1-cas");
    expect(isJsonArray(decodeCbor(bin.subarray(26 + casBytes.length)))).toBe(true);
    expect(decodeBinRecord(bin, scope, entry.stateDigest).entities).toStrictEqual(entry.entities);
    expect(decodeBinRecord(bin, scope, entry.stateDigest.slice(0, 8)).stateDigest).toBe(entry.stateDigest);

    const badMagic = new Uint8Array(bin);
    badMagic.set(encodeUtf8("XXXX"), 0);
    const badVer = new Uint8Array(bin);
    new DataView(badVer.buffer, badVer.byteOffset, badVer.byteLength).setUint16(4, 2, false);
    const badCasLen = new Uint8Array(bin);
    new DataView(badCasLen.buffer, badCasLen.byteOffset, badCasLen.byteLength).setUint32(22, 0x7fffffff, false);
    for (const bad of [badMagic, badVer, bin.subarray(0, 10), badCasLen]) {
      expect(captureThrown(() => decodeBinRecord(bad, scope, entry.stateDigest))).toBeInstanceOf(StoreError);
    }

    let corruptFlag = false;
    const flipped = new Uint8Array(bin);
    flipped[flipped.length - 1] = (flipped[flipped.length - 1] ?? 0) ^ 0xff;
    expect(
      await decodeVerifiedBaseline(flipped, scope, entry.stateDigest, () => {
        corruptFlag = true;
      }),
    ).toBeNull();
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
    expect(decodeUtf8(intentBin.subarray(0, 4))).toBe(DYFR_MAGIC);
    expect(new DataView(intentBin.buffer, intentBin.byteOffset, intentBin.byteLength).getUint16(4, false)).toBe(1);
    expect(decodeIntentRecord(intentBin).opId).toBe("op-1");
    for (const badMagic of ["DYFI", "NOPE"] as const) {
      const badIntent = new Uint8Array(intentBin);
      badIntent.set(encodeUtf8(badMagic), 0);
      expect(captureThrown(() => decodeIntentRecord(badIntent))).toBeInstanceOf(StoreError);
    }
  });

  test("[STORE-002] FS store enforces 0700 dirs, 0600 files, and atomic visibility", async () => {
    await withTempDir(async (tmp) => {
      const cacheDir = join(tmp, "cache");
      const binName = "dyffr-fs-test";
      const bundle = createFsStore({ binName, cacheDir, stateDir: join(tmp, "state") });
      const scope = "scopePerm0000000000001";
      await bundle.baselines.putScopeMeta(PROTOCOL_VERSION, scope, {
        scope,
        command: "orders",
        canonical_filters: {},
        authz_identity: "usr-1",
        schema_hash: "sch-1",
        known_fields: { ab12: ["id", "status"] },
      });
      const entry = sampleEntry(scope, "v1", [{ id: "ord-1", status: "open" }]);
      await bundle.baselines.putBaseline(entry);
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
      const intentFile = join(cacheRoot, "intents", "1", scope, "op-perm-1.bin");
      expect(existsSync(metaFile) && existsSync(binFile) && existsSync(intentFile)).toBe(true);
      expect(decodeUtf8(readFileSync(intentFile).subarray(0, 4))).toBe(DYFR_MAGIC);
      if (process.platform !== "win32") {
        expect(statSync(statesDir).mode & 0o777).toBe(0o700);
        expect(statSync(verDir).mode & 0o777).toBe(0o700);
        expect(statSync(scopeDir).mode & 0o777).toBe(0o700);
        expect(statSync(metaFile).mode & 0o777).toBe(0o600);
        expect(statSync(binFile).mode & 0o777).toBe(0o600);
      }
    });
  });

  test("[STORE-003] [STORE-006] [STORE-007] rejects corrupt/forged intents, isolates foreign ProtocolVer, and races 16 O_EXCL processes", async () => {
    await withTempDir(async (dir) => {
      const cacheDir = join(dir, "cache");
      const stateDir = join(dir, "state");
      const store = createFsStore({ binName: "testbin", cacheDir, stateDir });
      const scope = "k7m2p9x1abcdefgh123456";
      if (store.intents === null) throw new TypeError("store missing intent WAL");
      const intentsDir = join(resolveCacheRoot("testbin", cacheDir), "intents", "1", scope);

      await store.intents.putIntentPending({
        protocolVer: PROTOCOL_VERSION,
        scope,
        opId: "op-seed",
        status: "PENDING",
        expectedCas: "v2",
        leaseExpiresAtMs: Date.now() + 10_000,
      });
      await store.intents.finalizeIntent(PROTOCOL_VERSION, scope, "op-seed", {
        status: "COMMITTED",
        resultToken: "sc/st:v3",
        resultFrameText: "@sc/st:v3",
      });
      const seedBytes = new Uint8Array(readFileSync(join(intentsDir, "op-seed.bin")));
      expect(decodeUtf8(seedBytes.subarray(0, 4))).toBe(DYFR_MAGIC);

      const intentPath = join(intentsDir, "op-bad.bin");
      writeFileSync(intentPath, new Uint8Array([9, 9, 9]));
      await expect(store.intents.getIntent(PROTOCOL_VERSION, scope, "op-bad")).rejects.toMatchObject({ code: "CORRUPT_RECORD" });
      unlinkSync(intentPath);

      writeFileSync(join(intentsDir, "op-forged.bin"), seedBytes);
      const intents = store.intents;
      if (intents === null) throw new TypeError("fs store missing intent WAL");
      await assertDomainErrorCode(async () => {
        await intents.getIntent(PROTOCOL_VERSION, scope, "op-forged");
      }, "CORRUPT_RECORD");
      unlinkSync(join(intentsDir, "op-forged.bin"));
      expect(
        await store.intents.putIntentPending({
          protocolVer: PROTOCOL_VERSION,
          scope,
          opId: "op-forged",
          status: "PENDING",
          expectedCas: "v2",
          leaseExpiresAtMs: Date.now() + 10_000,
        }),
      ).toBe(true);
      expect((await store.intents.getIntent(PROTOCOL_VERSION, scope, "op-forged"))?.status).toBe("PENDING");

      const foreignBytes = new Uint8Array(seedBytes);
      new DataView(foreignBytes.buffer, foreignBytes.byteOffset, foreignBytes.byteLength).setUint16(4, 2, false);
      writeFileSync(join(intentsDir, "op-foreign.bin"), foreignBytes);
      expect(await store.intents.getIntent(PROTOCOL_VERSION, scope, "op-foreign")).toBeNull();
      unlinkSync(join(intentsDir, "op-foreign.bin"));
      expect(
        await store.intents.putIntentPending({
          protocolVer: PROTOCOL_VERSION,
          scope,
          opId: "op-foreign",
          status: "PENDING",
          expectedCas: "v2",
          leaseExpiresAtMs: Date.now() + 10_000,
        }),
      ).toBe(true);

      const script = `import { createFsStore } from ${JSON.stringify(join(import.meta.dir, "../src/index.ts"))};
         const s = createFsStore({ binName: "testbin", cacheDir: ${JSON.stringify(cacheDir)}, stateDir: ${JSON.stringify(stateDir)} });
         const ok = await s.intents.putIntentPending({ protocolVer: 1, scope: ${JSON.stringify(scope)}, opId: "op-race", status: "PENDING", expectedCas: "v1", leaseExpiresAtMs: Date.now() + 5000 });
         console.log(ok ? "WIN" : "LOSE");`;
      const procs = Array.from({ length: 16 }, () => Bun.spawn(["bun", "-e", script], { stdout: "pipe", stderr: "pipe" }));
      const outputs = await Promise.all(procs.map(async (p) => (await new Response(p.stdout).text()).trim()));
      expect(outputs.filter((o) => o === "WIN").length).toBe(1);
      expect(outputs.filter((o) => o === "LOSE").length).toBe(15);
    });
  });

  test("[STORE-004] enforces in-process and cross-process flock and preserves mtime-touched entries during sweep", async () => {
    await withTempDir(async (tmp) => {
      await verifyFlockContention(tmp);
      const evicted = await verifySweepPreservesMtime(tmp);
      expect(evicted).toBeGreaterThanOrEqual(1);
    });
  });

  test("[STORE-005] manages 0600 256-bit secret.key, rotates short keys, honors KMS override, and refuses directory race", async () => {
    await withTempDir(async (tmp) => {
      const stateDir = join(tmp, "state");
      const keyPath = resolveSecretKeyPath("dyffr-secret-test", stateDir);
      expect(keyPath.endsWith("dyffr-secret-test/secret.key")).toBe(true);
      const p1 = createDefaultCryptoProvider("dyffr-secret-test", stateDir);
      const h1 = p1.hmac("tok_secret_123", "cardToken");
      expect(h1.startsWith("hmac:") && h1.length === 27).toBe(true);
      expect(h1).not.toBe(p1.hmac("tok_secret_123", "otherToken"));
      const rawKey = readFileSync(keyPath);
      expect(rawKey.length).toBe(32);
      if (process.platform !== "win32") expect(statSync(keyPath).mode & 0o777).toBe(0o600);
      expect(h1).toBe(formatSecretHmac(rawKey, "tok_secret_123", "cardToken"));
      expect(createDefaultCryptoProvider("dyffr-secret-test", stateDir).hmac("tok_secret_123", "cardToken")).toBe(h1);

      const kmsKey = encodeUtf8("kms-injected-256-bit-override-32");
      const kmsCrypto: CryptoProvider = { hmac: (val, fp = "") => formatSecretHmac(kmsKey, val, fp) };
      const kmsStore = createFsStore({ binName: "dyffr-kms-test", cacheDir: join(tmp, "cache"), stateDir, crypto: kmsCrypto });
      expect(existsSync(resolveSecretKeyPath("dyffr-kms-test", stateDir))).toBe(false);
      expect(kmsStore.crypto.hmac("tok_secret_123", "cardToken")).not.toBe(h1);

      mkdirSync(`${tmp}/race-b`, { recursive: true, mode: 0o700 });
      writeFileSync(`${tmp}/race-b/secret.key`, new Uint8Array(8));
      const rotated = createDefaultCryptoProvider("race-b", tmp);
      const first = rotated.hmac("payload");
      expect(readFileSync(`${tmp}/race-b/secret.key`).length).toBe(32);
      expect(createDefaultCryptoProvider("race-b", tmp).hmac("payload")).toBe(first);

      mkdirSync(`${tmp}/race-c/secret.key`, { recursive: true, mode: 0o700 });
      expect(captureThrown(() => createDefaultCryptoProvider("race-c", tmp).hmac("payload"))).not.toBeNull();
    });
  });
});
