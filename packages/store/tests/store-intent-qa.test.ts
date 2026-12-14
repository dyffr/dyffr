import { describe, expect, it } from "bun:test";
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DYFR_MAGIC, type IntentRecord, PROTOCOL_VERSION, decodeUtf8 } from "@dyffr/contracts";
import { assertDomainErrorCode, withTempDir } from "../../../scripts/test-invariants";
import { createFsStore, resolveCacheRoot } from "../src/index";

describe("STORE-INTENT-VERIFY-ON-READ-QA", () => {
  it("[STORE-006] IntentStore rejects forged opId copies and isolates foreign ProtocolVer files in intents/1/", async () => {
    await withTempDir(async (tmp) => {
      const cacheDir = join(tmp, "cache");
      const stateDir = join(tmp, "state");
      const binName = "dyffr-intent-poison";
      const bundle = createFsStore({ binName, cacheDir, stateDir });
      const scope = "scopePoison00000000001";
      if (bundle.intents === null) throw new TypeError("intents required");
      await bundle.intents.putIntentPending({
        protocolVer: PROTOCOL_VERSION,
        scope,
        opId: "op-seed",
        status: "PENDING",
        expectedCas: "v2",
        leaseExpiresAtMs: Date.now() + 10_000,
      });
      await bundle.intents.finalizeIntent(PROTOCOL_VERSION, scope, "op-seed", {
        status: "COMMITTED",
        resultToken: "sc/st:v3",
        resultFrameText: "@sc/st:v3",
      });
      const intentsDir = join(resolveCacheRoot(binName, cacheDir), "intents", "1", scope);
      const seedBytes = new Uint8Array(readFileSync(join(intentsDir, "op-seed.bin")));

      writeFileSync(join(intentsDir, "op-forged.bin"), seedBytes);
      await assertDomainErrorCode(() => {
        if (bundle.intents === null) throw new TypeError("intents required");
        return bundle.intents.getIntent(PROTOCOL_VERSION, scope, "op-forged").then(() => undefined);
      }, "CORRUPT_RECORD");
      unlinkSync(join(intentsDir, "op-forged.bin"));
      expect(
        await bundle.intents.putIntentPending({
          protocolVer: PROTOCOL_VERSION,
          scope,
          opId: "op-forged",
          status: "PENDING",
          expectedCas: "v2",
          leaseExpiresAtMs: Date.now() + 10_000,
        }),
      ).toBe(true);
      const freshForged = await bundle.intents.getIntent(PROTOCOL_VERSION, scope, "op-forged");
      expect(freshForged?.opId).toBe("op-forged");
      expect(freshForged?.status).toBe("PENDING");

      const foreignBytes = new Uint8Array(seedBytes);
      new DataView(foreignBytes.buffer, foreignBytes.byteOffset, foreignBytes.byteLength).setUint16(4, 2, false);
      writeFileSync(join(intentsDir, "op-foreign.bin"), foreignBytes);
      let foreign: IntentRecord | null = null;
      let foreignThrew: unknown = null;
      try {
        foreign = await bundle.intents.getIntent(PROTOCOL_VERSION, scope, "op-foreign");
      } catch (err) {
        foreignThrew = err;
      }
      expect(foreignThrew).toBeNull();
      expect(foreign).toBeNull();
      unlinkSync(join(intentsDir, "op-foreign.bin"));
      expect(
        await bundle.intents.putIntentPending({
          protocolVer: PROTOCOL_VERSION,
          scope,
          opId: "op-foreign",
          status: "PENDING",
          expectedCas: "v2",
          leaseExpiresAtMs: Date.now() + 10_000,
        }),
      ).toBe(true);
    });
  });

  it("[STORE-007] intent .bin header magic matches spec-documented DYFR (conflicts with DYFI until spec or code aligns)", async () => {
    await withTempDir(async (tmp) => {
      const cacheDir = join(tmp, "cache");
      const stateDir = join(tmp, "state");
      const bundle = createFsStore({ binName: "dyffr-intent-magic", cacheDir, stateDir });
      if (bundle.intents === null) throw new TypeError("intents required");
      const scope = "scopeMagic000000000001";
      await bundle.intents.putIntentPending({
        protocolVer: PROTOCOL_VERSION,
        scope,
        opId: "op-magic",
        status: "PENDING",
        expectedCas: "v1",
        leaseExpiresAtMs: Date.now() + 10_000,
      });
      const raw = new Uint8Array(
        readFileSync(join(resolveCacheRoot("dyffr-intent-magic", cacheDir), "intents", "1", scope, "op-magic.bin")),
      );
      expect(decodeUtf8(raw.subarray(0, 4))).toBe(DYFR_MAGIC);
    });
  });
});
