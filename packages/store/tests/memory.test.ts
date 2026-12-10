import { describe, expect, test } from "bun:test";
import { type BaselineEntry, PROTOCOL_VERSION } from "@dyffr/contracts";
import { createMemoryStore } from "../src/index";
import { MemoryBaselineStore } from "../src/memory.wire";

function entry(scope: string, stateDigest: string, cas: string): BaselineEntry {
  return { protocolVer: PROTOCOL_VERSION, scope, stateDigest, cas, entities: [{ id: "1" }] };
}

describe("@dyffr/store memory backend", () => {
  test("[STORE-003] round-trips baselines with prefix resolution, ambiguity, and LRU eviction", async () => {
    const store = createMemoryStore();
    await store.baselines.putBaseline(entry("scope-alpha", "state1111", "v1"));
    await store.baselines.putBaseline(entry("scope-beta", "state2222", "v2"));
    const hit = await store.baselines.getBaseline(PROTOCOL_VERSION, "scope-alpha", "state1111");
    expect(hit?.cas).toBe("v1");
    expect(hit?.entities.map((e) => e["id"])).toStrictEqual(["1"]);
    const scopePrefix = await store.baselines.getBaseline(PROTOCOL_VERSION, "scope-al", "state1111");
    expect(scopePrefix?.cas).toBe("v1");
    expect(await store.baselines.getBaseline(PROTOCOL_VERSION, "scope-alpha", "state1111")).not.toBeNull();
    expect(await store.baselines.getBaseline(PROTOCOL_VERSION, "scope-alpha", "state9")).toBeNull();
    expect(await store.baselines.getBaseline(PROTOCOL_VERSION, "scope-", "state1111")).toBeNull();
    expect(await store.baselines.getBaseline(PROTOCOL_VERSION, "missing-scope", "state1111")).toBeNull();
  });

  test("evicts least-recently-used baselines beyond maxEntriesPerScope", async () => {
    const store = new MemoryBaselineStore(2);
    await store.putBaseline(entry("s", "aaa1", "v1"));
    await store.putBaseline(entry("s", "bbb2", "v2"));
    await store.putBaseline(entry("s", "ccc3", "v3"));
    expect(await store.getBaseline(PROTOCOL_VERSION, "s", "aaa1")).toBeNull();
    expect((await store.getBaseline(PROTOCOL_VERSION, "s", "bbb2"))?.cas).toBe("v2");
    expect((await store.getBaseline(PROTOCOL_VERSION, "s", "ccc3"))?.cas).toBe("v3");
    expect(store.maxEntriesPerScope).toBe(2);
  });

  test("stores scope metadata with prefix lookup", async () => {
    const store = createMemoryStore();
    const meta = {
      scope: "scopedir",
      command: "orders",
      canonical_filters: { tier: "vip" },
      authz_identity: "staff",
      schema_hash: "sh",
      known_fields: {},
    };
    await store.baselines.putScopeMeta(PROTOCOL_VERSION, "scopedir", meta);
    const got = await store.baselines.getScopeMeta(PROTOCOL_VERSION, "scopedir");
    expect(got?.canonical_filters).toStrictEqual({ tier: "vip" });
    expect(await store.baselines.getScopeMeta(PROTOCOL_VERSION, "nope")).toBeNull();
  });

  test("sweeps expired and over-budget baselines", async () => {
    const state = await import("../src/memory.core");
    const memState = state.createMemoryStoreStateCore(64);
    await state.memoryPutBaselineCore(memState, entry("s", "old1", "v1"));
    await state.memoryPutBaselineCore(memState, entry("s", "old2", "v2"));
    const stale = entry("s", "stale9", "v0");
    await state.memoryPutBaselineCore(memState, { ...stale, createdAtMs: 1 });
    const removedTtl = await state.memorySweepCore(memState, 100000, 50);
    expect(removedTtl).toBe(1);
    const removedBytes = await state.memorySweepCore(memState, 256, 0);
    expect(removedBytes).toBe(1);
    const finalGet = await state.memoryGetBaselineCore(memState, PROTOCOL_VERSION, "s", "old2");
    expect(finalGet?.cas).toBe("v2");
    const meta = { scope: "mx", command: "orders", canonical_filters: {}, authz_identity: "staff", schema_hash: "sh", known_fields: {} };
    await state.memoryPutScopeMetaCore(memState, PROTOCOL_VERSION, "mx", meta);
    expect((await state.memoryGetScopeMetaCore(memState, PROTOCOL_VERSION, "mx"))?.canonical_filters).toStrictEqual({});
  });

  test("provides intent store with dedupe, finalize, and disable option", async () => {
    const store = createMemoryStore();
    const intents = store.intents;
    expect(intents === null).toBe(false);
    if (intents === null) throw new TypeError("memory store missing intents");
    const inserted = await intents.putIntentPending({
      protocolVer: PROTOCOL_VERSION,
      scope: "sc",
      opId: "op-1",
      status: "PENDING",
      expectedCas: "v1",
      leaseExpiresAtMs: Date.now() + 1000,
    });
    expect(inserted).toBe(true);
    const duplicate = await intents.putIntentPending({
      protocolVer: PROTOCOL_VERSION,
      scope: "sc",
      opId: "op-1",
      status: "PENDING",
      expectedCas: "v1",
      leaseExpiresAtMs: Date.now() + 1000,
    });
    expect(duplicate).toBe(false);
    const pending = await intents.getIntent(PROTOCOL_VERSION, "sc", "op-1");
    expect(pending?.status).toBe("PENDING");
    expect(await intents.getIntent(PROTOCOL_VERSION, "sc", "op-404")).toBeNull();
    await intents.finalizeIntent(PROTOCOL_VERSION, "sc", "op-1", {
      status: "COMMITTED",
      resultToken: "t",
      resultFrameText: "@t",
    });
    const committed = await intents.getIntent(PROTOCOL_VERSION, "sc", "op-1");
    expect(committed?.status).toBe("COMMITTED");
    expect(committed?.resultFrameText).toBe("@t");
    expect(store.crypto !== undefined).toBe(true);
  });

  test("disables intents when requested", async () => {
    const store = createMemoryStore({ withIntents: false });
    expect(store.intents).toBeNull();
    await store.baselines.putBaseline(entry("s", "ddd4", "v4"));
    expect((await store.baselines.getBaseline(PROTOCOL_VERSION, "s", "ddd4"))?.cas).toBe("v4");
  });
});
