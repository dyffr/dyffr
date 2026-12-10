import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { PROTOCOL_VERSION } from "@dyffr/contracts";
import { withTempDir } from "../../../scripts/test-invariants";
import { createFsStore, createMemoryStore } from "../src/index";
import {
  acquireFlock,
  createDefaultCryptoProvider,
  decodeBinRecord,
  encodeBinRecord,
  releaseFlock,
  resolveSecretKeyPath,
  tryAcquireFlock,
} from "../src/index";
import { MemoryBaselineStore } from "../src/memory.wire";

describe("@dyffr/store edge paths", () => {
  test("[STORE-001] encodes and decodes binary baseline records", async () => {
    const bytes = encodeBinRecord({
      protocolVer: PROTOCOL_VERSION,
      scope: "scopescope",
      stateDigest: "m3b8x2v9abcdefgh12345w",
      cas: "v1",
      entities: [{ id: "1" }],
    });
    const decoded = decodeBinRecord(bytes, "scopescope", "m3b8x2v9abcdefgh12345w");
    expect(decoded.cas).toBe("v1");
    expect(decoded.entities.map((e) => e["id"])).toStrictEqual(["1"]);
  });

  test("[STORE-004] acquires, contends, and releases file locks", async () => {
    await withTempDir(async (dir) => {
      const lockPath = `${dir}/x.lock`;
      const first = acquireFlock(lockPath);
      expect(first.path).toBe(lockPath);
      const contend = tryAcquireFlock(lockPath);
      expect(contend).toBeNull();
      releaseFlock(first);
      const again = tryAcquireFlock(lockPath);
      expect(again === null).toBe(false);
      if (again === null) throw new TypeError("expected lock after release");
      releaseFlock(again);
    });
  });

  test("[STORE-005] resolves secret key paths and provides default crypto provider", async () => {
    await withTempDir(async (dir) => {
      const path = resolveSecretKeyPath("shop", dir);
      expect(path.endsWith("shop/secret.key")).toBe(true);
      expect(path.startsWith(dir)).toBe(true);
      const crypto = createDefaultCryptoProvider("shop", dir);
      const a = crypto.hmac("value-one");
      const b = crypto.hmac("value-two");
      expect(a.startsWith("hmac:")).toBe(true);
      expect(a).not.toBe(b);
      expect(crypto.hmac("value-one")).toBe(a);
    });
  });

  test("fs store sweeps and reads scope metadata", async () => {
    await withTempDir(async (dir) => {
      const store = createFsStore({ binName: "edge-test", cacheDir: `${dir}/cache`, stateDir: `${dir}/state` });
      await store.baselines.putBaseline({
        protocolVer: PROTOCOL_VERSION,
        scope: "k7m2p9x1abc1",
        stateDigest: "m3b8x2v9abcdefgh1234w1",
        cas: "v1",
        entities: [{ id: "1" }],
      });
      const removed = await store.baselines.sweep?.(100000, 0);
      expect(removed === undefined || removed >= 0).toBe(true);
      await store.baselines.putScopeMeta(PROTOCOL_VERSION, "k7m2p9x1abc1", {
        scope: "k7m2p9x1abc1",
        command: "orders",
        canonical_filters: { tier: "vip" },
        authz_identity: "staff",
        schema_hash: "sh",
      });
      const meta = await store.baselines.getScopeMeta(PROTOCOL_VERSION, "k7m2p9x1abc1");
      expect(meta?.command).toBe("orders");
    });
  });

  test("memory class exposes scope metadata and sweep wrappers", async () => {
    const store = new MemoryBaselineStore(8);
    const ephemeral = createMemoryStore();
    const provider = ephemeral.crypto;
    if (provider === undefined) throw new TypeError("memory store missing crypto");
    const versionId = provider.versionId;
    if (versionId === undefined) throw new TypeError("crypto provider missing versionId");
    const fielded = provider.hmac("value", "field.path");
    const otherField = provider.hmac("value", "other.path");
    const version = versionId("value");
    const otherVersion = versionId("value-two");
    expect(provider.hmac("value", "field.path")).toBe(fielded);
    expect(versionId("value")).toBe(version);
    expect(otherField).not.toBe(fielded);
    expect(otherVersion).not.toBe(version);
    await store.putScopeMeta(PROTOCOL_VERSION, "scopescope", {
      scope: "scopescope",
      command: "orders",
      canonical_filters: {},
      authz_identity: "staff",
      schema_hash: "sh",
    });
    const meta = await store.getScopeMeta(PROTOCOL_VERSION, "scopescope");
    expect(meta?.command).toBe("orders");
    await store.putBaseline({ protocolVer: PROTOCOL_VERSION, scope: "s", stateDigest: "st1", cas: "v1", entities: [] });
    const removed = await store.sweep(1000000, 0);
    expect(removed).toBe(0);
    const intents = createMemoryStore().intents;
    expect(intents === null).toBe(false);
  });

  test("reuses, rotates, and refuses secret keys under creation races", async () => {
    await withTempDir(async (dir) => {
      mkdirSync(`${dir}/race-a`, { recursive: true, mode: 0o700 });
      writeFileSync(`${dir}/race-a/secret.key`, crypto.getRandomValues(new Uint8Array(32)));
      const a = createDefaultCryptoProvider("race-a", dir);
      const b = createDefaultCryptoProvider("race-a", dir);
      expect(a.hmac("payload", "field")).toBe(b.hmac("payload", "field"));

      mkdirSync(`${dir}/race-b`, { recursive: true, mode: 0o700 });
      writeFileSync(`${dir}/race-b/secret.key`, new Uint8Array(8));
      const rotated = createDefaultCryptoProvider("race-b", dir);
      const first = rotated.hmac("payload");
      expect(first).toBe(rotated.hmac("payload"));
      expect(readFileSync(`${dir}/race-b/secret.key`).length).toBe(32);
      const fresh = createDefaultCryptoProvider("race-b", dir);
      expect(fresh.hmac("payload")).toBe(first);

      mkdirSync(`${dir}/race-c/secret.key`, { recursive: true, mode: 0o700 });
      let threw = false;
      try {
        createDefaultCryptoProvider("race-c", dir).hmac("payload");
      } catch {
        threw = true;
      }
      expect(threw).toBe(true);
    });
  });
});
