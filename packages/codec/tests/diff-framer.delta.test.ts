import { describe, expect, it } from "bun:test";
import { type EntityRecord, type JsonObject, PROTOCOL_VERSION, type PrecondStatus, isJsonObject } from "@dyffr/contracts";
import { createFieldsRegistry, encodeFieldsTag, parseToken } from "@dyffr/viewsig";
import { captureThrown, makeMockCrypto } from "../../../scripts/test-helpers";
import { assertFrameJsonShape } from "../../../scripts/test-invariants";
import { CodecError, bindEntityPolicy, collapseTombstones, computeEntityDiffs, createCodec, createMemoryBaselineRing } from "../src/index";
import { ORDERS_SCOPE, makeRemoveOps, mkDataset } from "./diff-framer.helpers";
import { makeOrder, makeShopPolicy } from "./fixtures";

describe("CODEC-DIFF-FRAMER-DELTA", () => {
  it("[CODEC-008] computes RFC 6901 keyed diffs, atomic unkeyed arrays, and >=16 zero-survivor collapse", () => {
    const prev: readonly JsonObject[] = [
      {
        id: "ord-1",
        status: "open",
        tags: ["a", "b"],
        meta: { "a/b~c": 1, drop: true },
        items: [
          { sku: "sku-7", qty: 1 },
          { sku: "sku-8", qty: 2 },
        ],
      },
    ];
    const curr: readonly JsonObject[] = [
      {
        id: "ord-1",
        status: "shipped",
        tags: ["a", "b", "c"],
        meta: { "a/b~c": 2, added: "x" },
        items: [
          { sku: "sku-7", qty: 3 },
          { sku: "sku-9", qty: 1 },
        ],
      },
    ];
    const ops = computeEntityDiffs(prev, curr, "id", { items: "sku" });
    expect(ops.some((op) => op.kind === "replace" && op.pointer === "/status" && op.next === "shipped")).toBe(true);
    expect(ops.some((op) => op.kind === "replace" && op.pointer === "/tags")).toBe(true);
    expect(ops.some((op) => op.kind === "replace" && op.pointer === "/meta/a~1b~0c")).toBe(true);
    expect(ops.some((op) => op.kind === "insert" && op.pointer === "/meta/added")).toBe(true);
    expect(ops.some((op) => op.kind === "delete" && op.pointer === "/meta/drop")).toBe(true);
    expect(ops.some((op) => op.kind === "replace" && op.pointer === "/items/sku-7/qty")).toBe(true);
    expect(ops.some((op) => op.kind === "insert" && op.pointer === "/items/sku-9")).toBe(true);
    expect(ops.some((op) => op.kind === "delete" && op.pointer === "/items/sku-8")).toBe(true);

    const col15 = collapseTombstones(makeRemoveOps(15), []);
    expect(col15.length).toBe(15);
    expect(col15.every((op) => op.kind === "remove")).toBe(true);

    const col16Zero = collapseTombstones(makeRemoveOps(16), []);
    expect(col16Zero).toStrictEqual([{ kind: "collapse", prefix: "spam-", count: 16 }]);

    const col16OneSurvivor = collapseTombstones(makeRemoveOps(16), ["spam-17"]);
    expect(col16OneSurvivor.length).toBe(16);
    expect(col16OneSurvivor.every((op) => op.kind === "remove")).toBe(true);
  });

  it("[CODEC-012] framePlan emits precond lines with null token, zero cache write, and valid JSON envelopes", () => {
    const policy = makeShopPolicy();
    const ring = createMemoryBaselineRing({ maxEntriesPerScope: 4 });
    const codec = createCodec(policy, { crypto: makeMockCrypto(), protocolVer: PROTOCOL_VERSION });
    const curr = [makeOrder("ord-1", "vip", "open", 25, 1)];
    const next = [makeOrder("ord-1", "vip", "canceled", 25, 2)];

    const statuses: readonly PrecondStatus[] = ["ok", "stale", "unverified"];
    for (const precond of statuses) {
      const plan = codec.framePlan({ precond, cas: "v3", curr, next });
      expect(plan.kind).toBe("plan");
      expect(plan.token).toBeNull();
      expect(plan.text.startsWith(`? plan precond=${precond} cas=v3`)).toBe(true);
      const parsed = assertFrameJsonShape(plan.json, "plan");
      expect(parsed["precond"]).toBe(precond);
    }
    const planNoCas = codec.framePlan({ precond: "unverified", cas: null, curr, next });
    expect(planNoCas.text.startsWith("? plan precond=unverified cas=none")).toBe(true);
    expect(ring.get(PROTOCOL_VERSION, ORDERS_SCOPE, "anyState00000000000001")).toBeNull();

    const snap = codec.frame({
      scope: ORDERS_SCOPE,
      prev: null,
      curr: { state: codec.hashState(PROTOCOL_VERSION, curr), cas: "v1", entities: curr },
      view: { budget: 10 },
    });
    const snapJson = assertFrameJsonShape(snap.json, "snapshot");
    expect(snapJson["boundary"] !== undefined && isJsonObject(snapJson["boundary"])).toBe(true);
  });

  it("[CODEC-011] promotes on MaxDepth=5, touched>=0.30, heavy deltas, unknown tags, and ignores volatile priority", () => {
    const policy = makeShopPolicy();
    const reg = createFieldsRegistry();
    const codec = createCodec(policy, { crypto: makeMockCrypto(), protocolVer: PROTOCOL_VERSION, maxHop: 5, fieldsRegistry: reg });
    const scope = "bulkScope1234567890123";

    let prevEntities = mkDataset(0, "s0");
    let prevState = codec.hashState(PROTOCOL_VERSION, prevEntities);
    let prevFrame = codec.frame({ scope, prev: null, curr: { state: prevState, cas: "v0", entities: prevEntities }, view: {} });
    for (let step = 1; step <= 5; step++) {
      const nextEntities = mkDataset(1, `s${step}`);
      const nextState = codec.hashState(PROTOCOL_VERSION, nextEntities);
      const nextFrame = codec.frame({
        scope,
        prev: { state: prevState, cas: `v${step - 1}`, entities: prevEntities, viewSig: parseToken(prevFrame.token ?? "").viewSig },
        curr: { state: nextState, cas: `v${step}`, entities: nextEntities },
        view: {},
      });
      expect(nextFrame.kind).toBe("delta");
      expect(parseToken(nextFrame.token ?? "").viewSig?.hop).toBe(step);
      prevEntities = nextEntities;
      prevState = nextState;
      prevFrame = nextFrame;
    }
    const hop6Entities = mkDataset(1, "s6");
    const hop6Frame = codec.frame({
      scope,
      prev: { state: prevState, cas: "v5", entities: prevEntities, viewSig: parseToken(prevFrame.token ?? "").viewSig },
      curr: { state: codec.hashState(PROTOCOL_VERSION, hop6Entities), cas: "v6", entities: hop6Entities },
      view: {},
    });
    expect(hop6Frame.kind).toBe("snapshot");
    expect(parseToken(hop6Frame.token ?? "").viewSig?.hop ?? 0).toBe(0);

    const base100 = mkDataset(0, "base");
    const baseState = codec.hashState(PROTOCOL_VERSION, base100);
    const d29 = mkDataset(29, "m29");
    expect(
      codec.frame({
        scope,
        prev: { state: baseState, cas: "v0", entities: base100, viewSig: { hop: 0 } },
        curr: { state: codec.hashState(PROTOCOL_VERSION, d29), cas: "v1", entities: d29 },
        view: {},
      }).kind,
    ).toBe("delta");
    const d30 = mkDataset(30, "m30");
    expect(
      codec.frame({
        scope,
        prev: { state: baseState, cas: "v0", entities: base100, viewSig: { hop: 0 } },
        curr: { state: codec.hashState(PROTOCOL_VERSION, d30), cas: "v2", entities: d30 },
        view: {},
      }).kind,
    ).toBe("snapshot");

    const heavyPrev: EntityRecord[] = [
      { ...makeOrder("h-1", "std", "a", 1, 1), items: Array.from({ length: 20 }, (_, i) => ({ sku: `k-${i}`, qty: 1 })) },
    ];
    const heavyCurr: EntityRecord[] = [
      { ...makeOrder("h-1", "std", "b", 1, 2), items: Array.from({ length: 20 }, (_, i) => ({ sku: `n-${i}`, qty: 9 })) },
    ];
    expect(
      codec.frame({
        scope,
        prev: { state: codec.hashState(PROTOCOL_VERSION, heavyPrev), cas: "hv1", entities: heavyPrev, viewSig: { hop: 0 } },
        curr: { state: codec.hashState(PROTOCOL_VERSION, heavyCurr), cas: "hv2", entities: heavyCurr },
        view: {},
      }).kind,
    ).toBe("snapshot");

    const unknownTag = encodeFieldsTag(["status", "ship"], ["status"], false);
    expect(
      codec.frame({
        scope,
        prev: { state: baseState, cas: "v0", entities: base100, viewSig: { fieldsTag: unknownTag, hop: 0 } },
        curr: { state: codec.hashState(PROTOCOL_VERSION, d29), cas: "v1", entities: d29 },
        view: { fields: ["status"], fieldsRegistry: createFieldsRegistry() },
      }).kind,
    ).toBe("snapshot");

    const sliceA = codec.slice({
      entities: [makeOrder("ord-1", "std", "open", 25, 1), makeOrder("ord-2", "std", "open", 99, 2)],
      viewSig: null,
      priority: (e) => (e["etaMin"] === 25 ? 0 : 1),
    });
    const sliceB = codec.slice({
      entities: [makeOrder("ord-1", "std", "open", 99, 1), makeOrder("ord-2", "std", "open", 25, 2)],
      viewSig: null,
      priority: (e) => (e["etaMin"] === 25 ? 0 : 1),
    });
    expect(sliceA.map((e) => e["id"])).toStrictEqual(["ord-1", "ord-2"]);
    expect(sliceB.map((e) => e["id"])).toStrictEqual(["ord-1", "ord-2"]);
  });

  it("[CODEC-013] rejects null and non-array view.fields with typed CodecError instead of raw TypeError", () => {
    const codec = createCodec(makeShopPolicy(), { crypto: makeMockCrypto(), protocolVer: PROTOCOL_VERSION });
    const curr = [makeOrder("ord-001", "vip", "open", 25, 1)];
    const state = codec.hashState(PROTOCOL_VERSION, curr);
    const since = { scope: ORDERS_SCOPE, state, cas: "v1", viewSig: null };

    for (const rawFields of [null, "status"] as const) {
      const badFields = JSON.parse(JSON.stringify(rawFields)) as readonly string[];
      for (const fn of [
        () => codec.canTryUnchanged({ scope: ORDERS_SCOPE, since, view: { fields: badFields } }),
        () => codec.tryFrameUnchanged({ scope: ORDERS_SCOPE, since, currState: state, currCas: "v1", view: { fields: badFields } }),
        () => codec.frame({ scope: ORDERS_SCOPE, prev: null, curr: { state, cas: "v1", entities: curr }, view: { fields: badFields } }),
      ]) {
        const err = captureThrown(fn);
        expect(err).toBeInstanceOf(CodecError);
        expect(err).not.toBeInstanceOf(TypeError);
      }
    }
  });

  it("[CODEC-016] [CODEC-019] [CODEC-021] keeps >=16 delete collapse, pure widening, and >=2-change conflict as delta", () => {
    const codec = createCodec(makeShopPolicy(), { crypto: makeMockCrypto(), protocolVer: PROTOCOL_VERSION });
    const survivors = [1, 2, 3, 4].map((i) => makeOrder(`ord-00${String(i)}`, i === 1 ? "vip" : "std", "open", 25, 100));
    const spams = Array.from({ length: 16 }, (_, i) => makeOrder(`spam-${String(i + 1).padStart(2, "0")}`, "std", "open", 99, 100));
    const all = [...survivors, ...spams];
    const sAll = codec.hashState(PROTOCOL_VERSION, all);

    const f1 = codec.frame({
      scope: ORDERS_SCOPE,
      prev: null,
      curr: { state: sAll, cas: "v1", entities: all },
      view: { fields: ["status"] },
    });
    const tok1 = parseToken(f1.token ?? "");
    const col = codec.frame({
      scope: ORDERS_SCOPE,
      prev: { state: sAll, cas: "v1", entities: all, viewSig: tok1.viewSig },
      curr: { state: codec.hashState(PROTOCOL_VERSION, survivors), cas: "v2", entities: survivors },
      view: { fields: ["status"] },
    });
    expect(col.kind).toBe("delta");
    expect(col.text).toContain("- spam-* (16)");
    expect(col.text).not.toContain("+ ord-001");

    const widened = codec.frame({
      scope: ORDERS_SCOPE,
      prev: { state: sAll, cas: "v1", entities: all, viewSig: tok1.viewSig },
      curr: { state: sAll, cas: "v1", entities: all },
      view: { fields: ["status", "tier"] },
    });
    expect(widened.kind).toBe("delta");
    expect(widened.text).toContain('~ ord-001 +/tier "vip"');
    expect(widened.text).not.toContain("+ ord-001");

    const changed = all.map((e) => (e["id"] === "ord-002" || e["id"] === "ord-003" ? { ...e, status: "packed" } : e));
    const conflict = codec.frame({
      scope: ORDERS_SCOPE,
      prev: { state: sAll, cas: "v1", entities: all, viewSig: null },
      curr: { state: codec.hashState(PROTOCOL_VERSION, changed), cas: "v2", entities: changed },
      view: {},
    });
    expect(conflict.kind).toBe("delta");
    expect(conflict.text).toContain("~ ord-002 /status:");
    expect(conflict.text).toContain("~ ord-003 /status:");
    expect(conflict.text).not.toContain("+ ord-001");

    const openOrderPolicy = bindEntityPolicy("Order", {
      key: "id",
      identity: ["customer", "tier"],
      volatile: ["etaMin", "updatedAt"],
      secret: ["cardToken"],
      noise: ["reqId"],
      keyedMaps: { items: "sku" },
    });
    const openCodec = createCodec(openOrderPolicy, { crypto: makeMockCrypto(), protocolVer: PROTOCOL_VERSION });
    const o1 = {
      id: "o1",
      customer: "alice",
      tier: "vip",
      status: "pending",
      etaMin: 25,
      updatedAt: 111,
      cardToken: "t1",
      items: { "sku-9": { qty: 1, price: 50 } },
    };
    const o1b = { ...o1, status: "shipped" };
    const openDelta = openCodec.frame({
      scope: ORDERS_SCOPE,
      prev: { state: openCodec.hashState(PROTOCOL_VERSION, [o1]), cas: "v1", entities: [o1], viewSig: null },
      curr: { state: openCodec.hashState(PROTOCOL_VERSION, [o1b]), cas: "v2", entities: [o1b], upstreamTruncated: false },
      view: { fields: ["status", "items"] },
    });
    expect(openDelta.kind).toBe("delta");
    expect(openDelta.text).toContain('~ o1 /status: "pending"→"shipped"');
    expect(openDelta.text).not.toContain("+ o1");
  });
});
