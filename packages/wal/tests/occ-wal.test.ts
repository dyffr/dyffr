import { describe, expect, test } from "bun:test";
import { PROTOCOL_VERSION } from "@dyffr/contracts";
import { createMemoryStore } from "@dyffr/store";
import { createIntentWal } from "../src/index";

describe("@dyffr/wal", () => {
  test("immediate reconcile on PENDING retry, preserves frame kind, and rejects CAS reuse", async () => {
    const store = createMemoryStore();
    const wal = createIntentWal({ protocolVer: PROTOCOL_VERSION, leaseTtlMs: 30_000 });
    const intents = store.intents;
    expect(intents).not.toBeNull();
    if (intents === null) return;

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
  });
});
