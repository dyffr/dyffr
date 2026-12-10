import { describe, expect, test } from "bun:test";
import { type FramePayload, PROTOCOL_VERSION } from "@dyffr/contracts";
import { createMemoryStore } from "@dyffr/store";
import { assertDomainErrorCode } from "../../../scripts/test-invariants";
import { createIntentWal, formatAmbiguousFrame } from "../src/index";

const committedFrame: FramePayload = { kind: "snapshot", token: "sc/st:v2", text: "@sc/st:v2", json: '{"kind":"snapshot"}' };
const conflictFrame: FramePayload = { kind: "delta", token: null, text: "@conflict", json: '{"kind":"delta"}' };

describe("@dyffr/wal edge paths", () => {
  test("[WAL-001] replays committed intents and rejects op-id reuse with mismatched CAS", async () => {
    const store = createMemoryStore();
    const wal = createIntentWal({ protocolVer: PROTOCOL_VERSION, leaseTtlMs: 30000 });
    const intents = store.intents;
    if (intents === null) throw new TypeError("memory store missing intents");

    const first = await wal.run({
      store: intents,
      scope: "sc",
      opId: "op-commit",
      expectedCas: "v1",
      execute: async () => ({ kind: "committed", cas: "v2" }),
      reconcile: async () => null,
      renderCommitted: async () => committedFrame,
    });
    expect(first.status).toBe("committed");

    const replay = await wal.run({
      store: intents,
      scope: "sc",
      opId: "op-commit",
      expectedCas: "v1",
      execute: async () => ({ kind: "committed", cas: "v9" }),
      reconcile: async () => null,
      renderCommitted: async () => committedFrame,
    });
    expect(replay.status).toBe("committed");
    if (replay.status !== "committed") throw new TypeError("expected committed replay");
    expect(replay.replayed).toBe(true);

    const mismatch = await wal.run({
      store: intents,
      scope: "sc",
      opId: "op-commit",
      expectedCas: "v8",
      execute: async () => ({ kind: "committed", cas: "v9" }),
      reconcile: async () => null,
      renderCommitted: async () => committedFrame,
    });
    expect(mismatch.status).toBe("rejected");
    if (mismatch.status !== "rejected") throw new TypeError("expected rejected outcome");
    expect(mismatch.code).toBe("OP_ID_CONFLICT");
    expect(mismatch.retryable).toBe(false);
  });

  test("[WAL-001] replays aborted CAS conflicts and rejected outcomes", async () => {
    const store = createMemoryStore();
    const wal = createIntentWal({ protocolVer: PROTOCOL_VERSION, leaseTtlMs: 30000 });
    const intents = store.intents;
    if (intents === null) throw new TypeError("memory store missing intents");

    const aborted = await wal.run({
      store: intents,
      scope: "sc2",
      opId: "op-abort",
      expectedCas: "v1",
      execute: async () => ({ kind: "cas_conflict", actualCas: "v3", entities: [{ id: "1" }] }),
      reconcile: async () => null,
      renderCommitted: async () => committedFrame,
      renderConflict: async () => conflictFrame,
    });
    expect(aborted.status).toBe("cas_conflict");

    const replayConflict = await wal.run({
      store: intents,
      scope: "sc2",
      opId: "op-abort",
      expectedCas: "v1",
      execute: async () => ({ kind: "committed", cas: "v9" }),
      reconcile: async () => null,
      renderCommitted: async () => committedFrame,
    });
    expect(replayConflict.status).toBe("cas_conflict");

    await wal.run({
      store: intents,
      scope: "sc3",
      opId: "op-reject",
      expectedCas: null,
      execute: async () => ({ kind: "rejected", code: "NOT_FOUND", message: "gone", retryable: false }),
      reconcile: async () => null,
      renderCommitted: async () => committedFrame,
    });
    const replayRejected = await wal.run({
      store: intents,
      scope: "sc3",
      opId: "op-reject",
      expectedCas: null,
      execute: async () => ({ kind: "committed", cas: "v9" }),
      reconcile: async () => null,
      renderCommitted: async () => committedFrame,
    });
    expect(replayRejected.status).toBe("rejected");
    if (replayRejected.status !== "rejected") throw new TypeError("expected rejected outcome");
    expect(replayRejected.code).toBe("NOT_FOUND");
  });

  test("[WAL-002] marks execute crashes as ambiguous and renders ambiguous frames", async () => {
    const store = createMemoryStore();
    const wal = createIntentWal({ protocolVer: PROTOCOL_VERSION, leaseTtlMs: 30000 });
    const intents = store.intents;
    if (intents === null) throw new TypeError("memory store missing intents");
    const crashed = await wal.run({
      store: intents,
      scope: "sc4",
      opId: "op-crash",
      expectedCas: null,
      execute: async () => {
        throw new TypeError("simulated crash");
      },
      reconcile: async () => null,
      renderCommitted: async () => committedFrame,
    });
    expect(crashed.status).toBe("ambiguous");
    expect((await intents.getIntent(PROTOCOL_VERSION, "sc4", "op-crash"))?.status).toBe("PENDING");

    const frame = formatAmbiguousFrame("op-crash");
    expect(frame.kind).toBe("ambiguous");
    expect(frame.text).toBe("?! op-crash");
    expect(frame.token).toBeNull();
    const parsed = JSON.parse(frame.json) as { op_id?: string; kind?: string };
    expect(parsed.op_id).toBe("op-crash");
    expect(parsed.kind).toBe("ambiguous");

    await assertDomainErrorCode(async () => {
      await createIntentWal().run({
        store:
          store.intents ??
          (() => {
            throw new TypeError("unreachable");
          })(),
        scope: "sc5",
        opId: "",
        expectedCas: null,
        execute: async () => ({ kind: "committed", cas: "v9" }),
        reconcile: async () => null,
        renderCommitted: async () => committedFrame,
      });
    }, "MISSING_OP_ID");
  });
});
