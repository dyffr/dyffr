import { describe, expect, test } from "bun:test";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROTOCOL_VERSION } from "@dyffr/contracts";
import { withTempDir } from "../../../scripts/test-invariants";
import { createFsStore, resolveCacheRoot } from "../src/index";

describe("@dyffr/store", () => {
  test("verify-on-read corruption purge, fail-closed corrupt intent, and 16-proc O_EXCL race", async () => {
    await withTempDir(async (dir) => {
      const cacheDir = join(dir, "cache");
      const stateDir = join(dir, "state");
      const store = createFsStore({ binName: "testbin", cacheDir, stateDir });
      const state = "m3b8x2v9abcdefgh12345w";
      const scope = "k7m2p9x1abcdefgh123456";
      await store.baselines.putBaseline({
        protocolVer: PROTOCOL_VERSION,
        scope,
        stateDigest: state,
        cas: "v1",
        entities: [{ id: "ord-1" }],
      });
      expect((await store.baselines.getBaseline(PROTOCOL_VERSION, scope.slice(0, 8), state.slice(0, 8)))?.cas).toBe("v1");
      const binPath = join(resolveCacheRoot("testbin", cacheDir), "states", "1", scope, `${state}.bin`);
      writeFileSync(binPath, new Uint8Array([1, 2, 3, 4]));
      expect(await store.baselines.getBaseline(PROTOCOL_VERSION, scope, state)).toBeNull();
      expect(readdirSync(join(resolveCacheRoot("testbin", cacheDir), "states", "1", scope)).includes(`${state}.bin`)).toBe(false);

      const sig = store.crypto.hmac("tok", "cardToken");
      expect(sig.startsWith("hmac:")).toBe(true);
      expect(sig.length).toBe(27);

      const intentPath = join(resolveCacheRoot("testbin", cacheDir), "intents", "1", scope, "op-bad.bin");
      await store.intents?.putIntentPending({
        protocolVer: PROTOCOL_VERSION,
        scope,
        opId: "op-bad",
        status: "PENDING",
        expectedCas: "v1",
        leaseExpiresAtMs: Date.now() + 5000,
      });
      writeFileSync(intentPath, new Uint8Array([9, 9, 9]));
      await expect(store.intents?.getIntent(PROTOCOL_VERSION, scope, "op-bad")).rejects.toThrow();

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
});
