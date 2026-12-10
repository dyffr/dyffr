import { describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { PROTOCOL_VERSION } from "@dyffr/contracts";
import { createFsStore, createMemoryStore, resolveCacheRoot } from "@dyffr/store";
import { withTempDir } from "../../../scripts/test-invariants";
import { createIntentWal } from "../src/index";

describe("@dyffr/wal", () => {
  test("immediate reconcile on PENDING retry, LeaseTTL expiry, CAS mismatch, and fail-closed corrupt intent", async () => {
    const store = createMemoryStore();
    const wal = createIntentWal({ protocolVer: PROTOCOL_VERSION, leaseTtlMs: 1 });
    const intents = store.intents;
    if (intents === null) throw new TypeError("memory store missing intent WAL");

    const first = await wal.run({
      store: intents,
      scope: "s1",
      opId: "op-1",
      expectedCas: "v1",
      execute: async () => ({ kind: "ambiguous", message: "dropped" }),
      reconcile: async () => null,
      renderCommitted: async () => ({ kind: "snapshot", token: "s1/st:v2", text: "@s1/st:v2", json: '{"kind":"snapshot"}' }),
    });
    expect(first.status).toBe("ambiguous");

    await Bun.sleep(5);
    const expired = await wal.run({
      store: intents,
      scope: "s1",
      opId: "op-1",
      expectedCas: "v1",
      execute: async () => ({ kind: "committed", cas: "v2" }),
      reconcile: async () => null,
      renderCommitted: async () => ({ kind: "snapshot", token: "s1/st:v2", text: "@s1/st:v2", json: '{"kind":"snapshot"}' }),
    });
    expect(expired.status).toBe("ambiguous");
    expect((await intents.getIntent(PROTOCOL_VERSION, "s1", "op-1"))?.status).toBe("EXPIRED_AMBIGUOUS");

    const retry = await wal.run({
      store: intents,
      scope: "s1",
      opId: "op-1",
      expectedCas: "v1",
      execute: async () => ({ kind: "rejected", code: "BAD", message: "unused", retryable: false }),
      reconcile: async () => ({ kind: "committed", cas: "v2", entities: [{ id: "1" }] }),
      renderCommitted: async () => ({ kind: "snapshot", token: "s1/st:v2", text: "@s1/st:v2", json: '{"kind":"snapshot"}' }),
    });
    expect(retry.status).toBe("committed");
    if (retry.status === "committed") expect(retry.frame.kind).toBe("snapshot");

    const mismatch = await wal.run({
      store: intents,
      scope: "s1",
      opId: "op-1",
      expectedCas: "v99",
      execute: async () => ({ kind: "committed", cas: "v2" }),
      reconcile: async () => null,
      renderCommitted: async () => ({ kind: "delta", token: null, text: "", json: "{}" }),
    });
    expect(mismatch.status).toBe("rejected");

    await withTempDir(async (dir) => {
      const fsStore = createFsStore({ binName: "waltest", cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
      const fsIntents = fsStore.intents;
      if (fsIntents === null) return;
      await fsIntents.putIntentPending({
        protocolVer: PROTOCOL_VERSION,
        scope: "s1",
        opId: "op-corrupt",
        status: "PENDING",
        expectedCas: null,
        leaseExpiresAtMs: Date.now() + 5000,
      });
      writeFileSync(join(resolveCacheRoot("waltest", join(dir, "cache")), "intents", "1", "s1", "op-corrupt.bin"), new Uint8Array([0, 1]));
      let reExecuted = false;
      const corruptRes = await wal.run({
        store: fsIntents,
        scope: "s1",
        opId: "op-corrupt",
        expectedCas: null,
        execute: async () => {
          reExecuted = true;
          return { kind: "committed", cas: "v2" };
        },
        reconcile: async () => null,
        renderCommitted: async () => ({ kind: "snapshot", token: "s1/st:v2", text: "@s1/st:v2", json: "{}" }),
      });
      expect(corruptRes.status).toBe("ambiguous");
      expect(reExecuted).toBe(false);
    });
  });

  test("deduplicates COMMITTED retries without re-execution under parallel race", async () => {
    const store = createMemoryStore();
    const wal = createIntentWal({ protocolVer: PROTOCOL_VERSION, leaseTtlMs: 5000 });
    const intents = store.intents;
    if (intents === null) throw new TypeError("memory store missing intent WAL");
    let execCount = 0;
    const runCommitted = () =>
      wal.run({
        store: intents,
        scope: "s1",
        opId: "op-dedup",
        expectedCas: "v1",
        execute: async () => {
          execCount++;
          return { kind: "committed", cas: "v2" };
        },
        reconcile: async () => null,
        renderCommitted: async () => ({ kind: "snapshot", token: "s1/st:v2", text: "@s1/st:v2", json: '{"kind":"snapshot"}' }),
      });
    const outcomes = await Promise.all(Array.from({ length: 8 }, () => runCommitted()));
    expect(execCount).toBe(1);
    expect(outcomes.some((o) => o.status === "committed")).toBe(true);
    const replay = await runCommitted();
    expect(replay.status).toBe("committed");
    expect(execCount).toBe(1);
  });
});
