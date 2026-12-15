import { describe, expect, test } from "bun:test";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type FramePayload, PROTOCOL_VERSION } from "@dyffr/contracts";
import { createFsStore, createMemoryStore, resolveCacheRoot } from "@dyffr/store";
import { assertDomainErrorCode, withTempDir } from "../../../scripts/test-invariants";
import { createIntentWal, formatAmbiguousFrame } from "../src/index";

const snapFrame = (scope: string, cas = "v2"): FramePayload => ({
  kind: "snapshot",
  token: `${scope}/st:${cas}`,
  text: `@${scope}/st:${cas}`,
  json: '{"kind":"snapshot"}',
});
const conflictFrame: FramePayload = { kind: "delta", token: null, text: "@conflict", json: '{"kind":"delta"}' };

function buildSpawnRaceScript(cacheDir: string, stateDir: string, casPath: string): string {
  return `const { createFsStore } = await import(${JSON.stringify(join(import.meta.dir, "../../store/src/index.ts"))});
const { createIntentWal } = await import(${JSON.stringify(join(import.meta.dir, "../src/index.ts"))});
const { openSync, closeSync } = await import("node:fs");
const store = createFsStore({ binName: "walrace", cacheDir: ${JSON.stringify(cacheDir)}, stateDir: ${JSON.stringify(stateDir)} });
const intents = store.intents;
if (intents === null) throw new TypeError("store missing intents");
const wal = createIntentWal({ protocolVer: 1, leaseTtlMs: 20000 });
const result = await wal.run({
  store: intents,
  scope: "race",
  opId: process.env.WAL_OP_ID,
  expectedCas: "v1",
  execute: async () => {
    try {
      const fd = openSync(${JSON.stringify(casPath)}, "wx");
      closeSync(fd);
      return { kind: "committed", cas: "v2" };
    } catch {
      return { kind: "cas_conflict", actualCas: "v2" };
    }
  },
  reconcile: async () => null,
  renderCommitted: async () => ({ kind: "snapshot", token: "race/st:v2", text: "@race/st:v2", json: '{"kind":"snapshot"}' }),
});
console.log(result.status === "committed" ? "EXIT:0" : result.status === "cas_conflict" ? "EXIT:4" : \`EXIT:\${result.status}\`);`;
}

async function spawnWalRace(script: string, opIds: readonly string[]): Promise<string[]> {
  const procs = opIds.map((opId) =>
    Bun.spawn(["bun", "-e", script], { stdout: "pipe", stderr: "pipe", env: { ...process.env, WAL_OP_ID: opId } }),
  );
  return Promise.all(procs.map(async (p) => (await new Response(p.stdout).text()).trim()));
}

describe("@dyffr/wal", () => {
  test("[WAL-001] replays committed, cas_conflict, and rejected intents while enforcing op-id CAS match", async () => {
    const intents = createMemoryStore().intents;
    if (intents === null) throw new TypeError("memory store missing intents");
    const wal = createIntentWal({ protocolVer: PROTOCOL_VERSION, leaseTtlMs: 30_000 });

    const first = await wal.run({
      store: intents,
      scope: "sc",
      opId: "op-commit",
      expectedCas: "v1",
      execute: async () => ({ kind: "committed", cas: "v2" }),
      reconcile: async () => null,
      renderCommitted: async () => snapFrame("sc"),
    });
    expect(first.status).toBe("committed");
    const replay = await wal.run({
      store: intents,
      scope: "sc",
      opId: "op-commit",
      expectedCas: "v1",
      execute: async () => ({ kind: "committed", cas: "v9" }),
      reconcile: async () => null,
      renderCommitted: async () => snapFrame("sc"),
    });
    expect(replay.status === "committed" && replay.replayed).toBe(true);
    const mismatch = await wal.run({
      store: intents,
      scope: "sc",
      opId: "op-commit",
      expectedCas: "v8",
      execute: async () => ({ kind: "committed", cas: "v9" }),
      reconcile: async () => null,
      renderCommitted: async () => snapFrame("sc"),
    });
    expect(mismatch.status === "rejected" && mismatch.code === "OP_ID_CONFLICT" && !mismatch.retryable).toBe(true);

    await wal.run({
      store: intents,
      scope: "sc2",
      opId: "op-abort",
      expectedCas: "v1",
      execute: async () => ({ kind: "cas_conflict", actualCas: "v3", entities: [{ id: "1" }] }),
      reconcile: async () => null,
      renderCommitted: async () => snapFrame("sc2"),
      renderConflict: async () => conflictFrame,
    });
    expect(
      (
        await wal.run({
          store: intents,
          scope: "sc2",
          opId: "op-abort",
          expectedCas: "v1",
          execute: async () => ({ kind: "committed", cas: "v9" }),
          reconcile: async () => null,
          renderCommitted: async () => snapFrame("sc2"),
        })
      ).status,
    ).toBe("cas_conflict");

    await wal.run({
      store: intents,
      scope: "sc3",
      opId: "op-reject",
      expectedCas: null,
      execute: async () => ({ kind: "rejected", code: "NOT_FOUND", message: "gone", retryable: false }),
      reconcile: async () => null,
      renderCommitted: async () => snapFrame("sc3"),
    });
    const rejReplay = await wal.run({
      store: intents,
      scope: "sc3",
      opId: "op-reject",
      expectedCas: null,
      execute: async () => ({ kind: "committed", cas: "v9" }),
      reconcile: async () => null,
      renderCommitted: async () => snapFrame("sc3"),
    });
    expect(rejReplay.status === "rejected" && rejReplay.code).toBe("NOT_FOUND");
  });

  test("[WAL-002] immediate reconcile on PENDING retry, LeaseTTL expiry, CAS mismatch, and fail-closed corrupt intent", async () => {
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
      renderCommitted: async () => snapFrame("s1"),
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
      renderCommitted: async () => snapFrame("s1"),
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
      renderCommitted: async () => snapFrame("s1"),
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
        renderCommitted: async () => snapFrame("s1"),
      });
      expect(corruptRes.status).toBe("ambiguous");
      expect(reExecuted).toBe(false);
    });

    const crashed = await wal.run({
      store: intents,
      scope: "sc4",
      opId: "op-crash",
      expectedCas: null,
      execute: async () => {
        throw new TypeError("simulated crash");
      },
      reconcile: async () => null,
      renderCommitted: async () => snapFrame("sc4"),
    });
    expect(crashed.status).toBe("ambiguous");
    expect((await intents.getIntent(PROTOCOL_VERSION, "sc4", "op-crash"))?.status).toBe("PENDING");

    const frame = formatAmbiguousFrame("op-crash");
    expect(frame.kind).toBe("ambiguous");
    expect(frame.text).toBe("?! op-crash");
    expect(frame.token).toBeNull();
    expect(JSON.parse(frame.json)).toMatchObject({ op_id: "op-crash", kind: "ambiguous" });
    await assertDomainErrorCode(async () => {
      await createIntentWal().run({
        store: intents,
        scope: "sc5",
        opId: "",
        expectedCas: null,
        execute: async () => ({ kind: "committed", cas: "v9" }),
        reconcile: async () => null,
        renderCommitted: async () => snapFrame("sc5"),
      });
    }, "MISSING_OP_ID");
  });

  test("[WAL-003] deduplicates COMMITTED retries without re-execution under parallel race", async () => {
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
        renderCommitted: async () => snapFrame("s1"),
      });
    await Promise.all(Array.from({ length: 8 }, () => runCommitted()));
    expect(execCount).toBe(1);

    const replay = await runCommitted();
    expect(replay.status).toBe("committed");
    expect(execCount).toBe(1);
  });

  test("[WAL-003] 16 concurrent Bun.spawn processes race on a shared FS store for CAS exclusion and idempotency", async () => {
    await withTempDir(async (dir) => {
      const cacheDir = join(dir, "cache");
      const stateDir = join(dir, "state");
      const script = buildSpawnRaceScript(cacheDir, stateDir, join(dir, "cas-distinct.lock"));
      const distinct = await spawnWalRace(
        script,
        Array.from({ length: 16 }, (_, i) => `op-distinct-${i}`),
      );
      expect(distinct.filter((o) => o === "EXIT:0").length).toBe(1);
      expect(distinct.filter((o) => o === "EXIT:4").length).toBe(15);
      const sameCas = join(dir, "cas-same.lock");
      const sameScript = buildSpawnRaceScript(cacheDir, stateDir, sameCas);
      const identical = await spawnWalRace(
        sameScript,
        Array.from({ length: 16 }, () => "op-same"),
      );
      expect(existsSync(sameCas)).toBe(true);
      expect(identical.every((o) => o === "EXIT:0" || o === "EXIT:4" || o === "EXIT:ambiguous")).toBe(true);
      const fsStore = createFsStore({ binName: "walrace", cacheDir, stateDir });
      const intents = fsStore.intents;
      if (intents === null) throw new TypeError("store missing intents");
      expect((await intents.getIntent(PROTOCOL_VERSION, "race", "op-same"))?.status).toBe("COMMITTED");
      const loserStatus = (await intents.getIntent(PROTOCOL_VERSION, "race", "op-distinct-0"))?.status;
      expect(loserStatus === "COMMITTED" || loserStatus === "ABORTED").toBe(true);
    });
  });
});
