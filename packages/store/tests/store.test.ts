import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { PROTOCOL_VERSION } from "@dyffr/contracts";
import { withTempDir } from "../../../scripts/test-invariants";
import { createFsStore } from "../src/index";

describe("@dyffr/store", () => {
  test("atomic FS baseline + intent persistence & HMAC-SHA256 key creation", async () => {
    await withTempDir(async (dir) => {
      const store = createFsStore({ binName: "testbin", cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
      const state = "m3b8x2v9abcdefgh12345w";
      const scope = "k7m2p9x1abcdefgh123456";
      await store.baselines.putBaseline({
        protocolVer: PROTOCOL_VERSION,
        scope,
        stateDigest: state,
        cas: "v1",
        entities: [{ id: "ord-1" }],
      });
      const hit = await store.baselines.getBaseline(PROTOCOL_VERSION, scope.slice(0, 8), state.slice(0, 8));
      expect(hit?.cas).toBe("v1");
      const sig = store.crypto.hmac("tok", "cardToken");
      expect(sig.startsWith("hmac:")).toBe(true);
      expect(sig.length).toBe(27);
      expect(
        await store.intents?.putIntentPending({
          protocolVer: PROTOCOL_VERSION,
          scope,
          opId: "op-1",
          status: "PENDING",
          expectedCas: "v1",
          leaseExpiresAtMs: Date.now() + 5000,
        }),
      ).toBe(true);
      expect(
        await store.intents?.putIntentPending({
          protocolVer: PROTOCOL_VERSION,
          scope,
          opId: "op-1",
          status: "PENDING",
          expectedCas: "v1",
          leaseExpiresAtMs: Date.now() + 5000,
        }),
      ).toBe(false);
    });
  });
});
