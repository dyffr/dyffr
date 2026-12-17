import { describe, expect, test } from "bun:test";
import { PROTOCOL_VERSION } from "@dyffr/contracts";
import { runBaselineStoreContract, runIntentStoreContract, sampleEntry } from "../../../scripts/store-contract";
import { createMemoryStore } from "../src/index";
import { MemoryBaselineStore } from "../src/memory.wire";

runBaselineStoreContract("Memory", async () => ({ baselines: createMemoryStore().baselines }));

runIntentStoreContract("Memory", async () => {
  const intents = createMemoryStore().intents;
  if (intents === null) throw new TypeError("memory store missing intents");
  return { intents };
});

describe("@dyffr/store memory backend", () => {
  test("[STORE-003] degrades on ambiguous scope prefixes and respects crypto domain separation", async () => {
    const store = createMemoryStore();
    await store.baselines.putBaseline(sampleEntry("scope-alpha", "v1", [{ id: "1" }], "state1111"));
    await store.baselines.putBaseline(sampleEntry("scope-beta", "v2", [{ id: "2" }], "state2222"));
    expect((await store.baselines.getBaseline(PROTOCOL_VERSION, "scope-al", "state1111"))?.cas).toBe("v1");
    expect(await store.baselines.getBaseline(PROTOCOL_VERSION, "scope-", "state1111")).toBeNull();

    const provider = store.crypto;
    const versionId = provider?.versionId;
    if (provider === undefined || versionId === undefined) throw new TypeError("memory store missing crypto/versionId");
    const fielded = provider.hmac("value", "field.path");
    expect(provider.hmac("value", "field.path")).toBe(fielded);
    expect(provider.hmac("value", "other.path")).not.toBe(fielded);
    const expectedVersionId = provider.hmac("value", "");
    expect(versionId("value")).toBe(expectedVersionId);
    expect(versionId("value-two")).not.toBe(versionId("value"));
  });

  test("evicts least-recently-used baselines beyond maxEntriesPerScope", async () => {
    const store = new MemoryBaselineStore(2);
    await store.putBaseline(sampleEntry("s", "v1", [{ id: "1" }], "aaa1"));
    await store.putBaseline(sampleEntry("s", "v2", [{ id: "1" }], "bbb2"));
    await store.putBaseline(sampleEntry("s", "v3", [{ id: "1" }], "ccc3"));
    expect(await store.getBaseline(PROTOCOL_VERSION, "s", "aaa1")).toBeNull();
    expect((await store.getBaseline(PROTOCOL_VERSION, "s", "bbb2"))?.cas).toBe("v2");
    expect((await store.getBaseline(PROTOCOL_VERSION, "s", "ccc3"))?.cas).toBe("v3");
    expect(store.maxEntriesPerScope).toBe(2);
    expect(await store.sweep(1_000_000, 0)).toBe(0);
  });

  test("sweeps expired and over-budget baselines", async () => {
    const state = await import("../src/memory.core");
    const memState = state.createMemoryStoreStateCore(64);
    await state.memoryPutBaselineCore(memState, sampleEntry("s", "v1", [{ id: "1" }], "old1"));
    await state.memoryPutBaselineCore(memState, sampleEntry("s", "v2", [{ id: "1" }], "old2"));
    await state.memoryPutBaselineCore(memState, { ...sampleEntry("s", "v0", [{ id: "1" }], "stale9"), createdAtMs: 1 });
    expect(await state.memorySweepCore(memState, 100_000, 50)).toBe(1);
    expect(await state.memorySweepCore(memState, 256, 0)).toBe(1);
    expect((await state.memoryGetBaselineCore(memState, PROTOCOL_VERSION, "s", "old2"))?.cas).toBe("v2");
  });

  test("disables intents when requested", async () => {
    const store = createMemoryStore({ withIntents: false });
    expect(store.intents).toBeNull();
    await store.baselines.putBaseline(sampleEntry("s", "v4", [{ id: "1" }], "ddd4"));
    expect((await store.baselines.getBaseline(PROTOCOL_VERSION, "s", "ddd4"))?.cas).toBe("v4");
  });
});
