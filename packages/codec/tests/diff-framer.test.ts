import { describe, expect, it } from "bun:test";
import { type DiffOp, type EntityRecord, type JsonObject, PROTOCOL_VERSION, type PrecondStatus, isJsonObject } from "@dyffr/contracts";
import { createFieldsRegistry, encodeFieldsTag, parseToken } from "@dyffr/viewsig";
import { captureThrown, makeMockCrypto, makeTaskRecord } from "../../../scripts/test-helpers";
import { assertFrameJsonShape } from "../../../scripts/test-invariants";
import { CodecError, bindEntityPolicy, collapseTombstones, computeEntityDiffs, createCodec, createMemoryBaselineRing } from "../src/index";
import { makeOrder, makeShopPolicy } from "./fixtures";

const ORDERS_SCOPE = "ordersScope12345678901";

function makeRemoveOps(n: number): readonly DiffOp[] {
  return Array.from({ length: n }, (_, i): DiffOp => ({ kind: "remove", key: `spam-${String(i + 1).padStart(2, "0")}` }));
}

function applyKeyedOpsToSlice(
  prev: readonly JsonObject[],
  ops: readonly DiffOp[],
  currFullByKey: ReadonlyMap<string, JsonObject>,
  keyField: string,
): readonly string[] {
  const visible = new Set<string>(prev.map((e) => String(e[keyField] ?? "")));
  for (const op of ops) {
    if (op.kind === "add" || op.kind === "reveal") visible.add(op.key);
    else if (op.kind === "remove") visible.delete(op.key);
  }
  const hasHide = ops.find((op): op is Extract<DiffOp, { readonly kind: "hide" }> => op.kind === "hide");
  if (hasHide !== undefined) {
    const out: string[] = [];
    for (const key of currFullByKey.keys()) {
      if (visible.has(key)) out.push(key);
    }
    return out;
  }
  return [...visible];
}

function mkDataset(mutCount: number, tag: string): EntityRecord[] {
  return Array.from({ length: 100 }, (_, i) => ({
    id: `ord-${String(i + 1).padStart(3, "0")}`,
    tier: "std",
    status: i < mutCount ? tag : "open",
    ship: `addr-${i}`,
    items: [{ sku: "sku-1", qty: 1 }],
    etaMin: i === 0 ? 25 : 99,
    updatedAt: 1,
    reqId: `r-${i}`,
    cardToken: `c-${i}`,
  }));
}

describe("CODEC-DIFF-AND-FRAMER", () => {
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

  it("[CODEC-009] tryFrameUnchanged short-circuits clean reads while loaded baseline checks volatile slices", () => {
    const policy = makeShopPolicy();
    const codec = createCodec(policy, { crypto: makeMockCrypto(), protocolVer: PROTOCOL_VERSION });
    const scope = ORDERS_SCOPE;
    const entities = [makeOrder("ord-001", "vip", "open", 25, 100)];
    const state1 = codec.hashState(PROTOCOL_VERSION, entities);
    const snap = codec.frame({
      scope,
      prev: null,
      curr: { state: state1, cas: "v1", entities },
      view: { fields: ["status"] },
    });
    expect(snap.token).not.toBeNull();
    const tok1 = parseToken(snap.token ?? "");

    const fastSame = codec.tryFrameUnchanged({
      scope,
      since: tok1,
      currState: state1,
      currCas: "v1",
      view: { fields: ["status"] },
    });
    expect(fastSame?.kind).toBe("unchanged");
    expect(fastSame?.text).toBe("=");
    expect(parseToken(fastSame?.token ?? "").viewSig?.hop ?? 0).toBe(0);

    const fastRotated = codec.tryFrameUnchanged({
      scope,
      since: tok1,
      currState: state1,
      currCas: "v2",
      view: { fields: ["status"] },
    });
    expect(fastRotated?.kind).toBe("unchanged");
    expect(fastRotated?.text.startsWith("=:v2")).toBe(true);
    expect(parseToken(fastRotated?.token ?? "").viewSig?.hop ?? 0).toBe(0);

    expect(
      codec.tryFrameUnchanged({
        scope,
        since: tok1,
        currState: state1,
        currCas: "v3",
        view: { fields: ["status", "etaMin"], budget: 75 },
      }),
    ).toBeNull();

    const volEntities: EntityRecord[] = Array.from({ length: 10 }, (_, i) =>
      makeOrder(`ord-00${i + 1}`, i === 0 ? "vip" : "std", "open", 25, 100),
    );
    const volState = codec.hashState(PROTOCOL_VERSION, volEntities);
    const snapVol = codec.frame({
      scope,
      prev: null,
      curr: { state: volState, cas: "v2", entities: volEntities },
      view: { fields: ["status", "etaMin"] },
    });
    const tokVol = parseToken(snapVol.token ?? "");
    const loadedUnchanged = codec.frame({
      scope,
      prev: { state: volState, cas: "v2", entities: volEntities, viewSig: tokVol.viewSig },
      curr: {
        state: volState,
        cas: "v3",
        entities: volEntities.map((e) => ({ ...e, updatedAt: Number(e["updatedAt"] ?? 0) + 100 })),
      },
      view: { fields: ["status", "etaMin"] },
    });
    expect(loadedUnchanged.kind).toBe("unchanged");
    expect(loadedUnchanged.text.startsWith("=:v3")).toBe(true);
    expect(parseToken(loadedUnchanged.token ?? "").viewSig?.hop ?? 0).toBe(tokVol.viewSig?.hop ?? 0);

    const loadedChanged = codec.frame({
      scope,
      prev: { state: volState, cas: "v2", entities: volEntities, viewSig: tokVol.viewSig },
      curr: {
        state: volState,
        cas: "v4",
        entities: volEntities.map((e) => (e["id"] === "ord-001" ? { ...e, etaMin: 18, updatedAt: 201 } : e)),
      },
      view: { fields: ["status", "etaMin"] },
    });
    expect(loadedChanged.kind).toBe("delta");
    expect(loadedChanged.text).toContain("18");
  });

  it("[CODEC-010] enforces (priority, key) windowing, reveal/displacement, off-window suppression, !big, and + truncation", () => {
    const policy = makeShopPolicy();
    const codec = createCodec(policy, { crypto: makeMockCrypto(), protocolVer: PROTOCOL_VERSION });
    const scope = ORDERS_SCOPE;
    const turn1Entities: EntityRecord[] = [
      makeOrder("ord-001", "vip", "open", 25, 100),
      makeOrder("ord-002", "std", "open", 25, 100),
      makeOrder("ord-003", "std", "open", 25, 100),
      makeOrder("ord-004", "std", "open", 25, 100),
      ...Array.from({ length: 16 }, (_, i) => makeOrder(`spam-${String(i + 1).padStart(2, "0")}`, "std", "open", 25, 100)),
    ];
    const s1 = codec.hashState(PROTOCOL_VERSION, turn1Entities);
    const f1 = codec.frame({
      scope,
      prev: null,
      curr: { state: s1, cas: "v1", entities: turn1Entities },
      view: { fields: ["status", "ship", "items"], budget: 75 },
    });
    expect(f1.sliceEntities.map((e) => e["id"])).toStrictEqual(["ord-001", "ord-002"]);
    expect(f1.envelope.boundary?.shown).toBe(2);
    expect(f1.envelope.boundary?.total).toBe(20);
    expect(f1.envelope.boundary?.after).toBe("ord-002");
    const tok1 = parseToken(f1.token ?? "");

    const turn2Entities: EntityRecord[] = [
      makeOrder("ord-001", "vip", "open", 25, 101),
      makeOrder("ord-002", "std", "open", 25, 101),
      makeOrder("ord-003", "std", "open", 25, 101),
      makeOrder("ord-004", "vip", "open", 25, 101),
    ];
    const s2 = codec.hashState(PROTOCOL_VERSION, turn2Entities);
    const f2 = codec.frame({
      scope,
      prev: { state: s1, cas: "v1", entities: turn1Entities, viewSig: tok1.viewSig },
      curr: { state: s2, cas: "v2", entities: turn2Entities },
      view: { fields: ["status", "ship", "items", "etaMin"], budget: 85 },
    });
    expect(f2.kind).toBe("delta");
    expect(f2.sliceEntities.map((e) => e["id"])).toStrictEqual(["ord-001", "ord-004"]);
    expect(f2.envelope.ops?.some((op) => op.kind === "remove" || op.kind === "collapse")).toBe(false);
    expect(f2.envelope.ops?.some((op) => op.kind === "reveal" && op.key === "ord-004")).toBe(true);
    expect(f2.envelope.ops?.some((op) => op.kind === "hide" && op.count === 1)).toBe(true);
    expect(f2.envelope.ops?.some((op) => op.kind === "insert" && op.key === "ord-001" && op.pointer === "/etaMin")).toBe(true);
    expect(f2.envelope.boundary?.shown).toBe(2);
    expect(f2.envelope.boundary?.total).toBe(4);
    expect(f2.envelope.boundary?.after).toBe("ord-004");

    const turn3Entities: EntityRecord[] = [
      makeOrder("ord-001", "vip", "open", 25, 101),
      makeOrder("ord-002", "std", "open", 25, 101),
      makeOrder("ord-003", "std", "canceled", 25, 102),
      makeOrder("ord-004", "vip", "open", 25, 101),
    ];
    const s3 = codec.hashState(PROTOCOL_VERSION, turn3Entities);
    const tok2 = parseToken(f2.token ?? "");
    const f3 = codec.frame({
      scope,
      prev: { state: s2, cas: "v2", entities: turn2Entities, viewSig: tok2.viewSig },
      curr: { state: s3, cas: "v3", entities: turn3Entities },
      view: { fields: ["status", "ship", "items", "etaMin"], budget: 85 },
    });
    expect(f3.kind).toBe("delta");
    expect(f3.envelope.ops).toStrictEqual([]);
    expect(f3.text.startsWith(`@${s3.slice(0, 8)}:v3`)).toBe(true);

    const fBig = codec.frame({
      scope,
      prev: null,
      curr: { state: s1, cas: "v1", entities: turn1Entities },
      view: { fields: ["status", "ship", "items"], budget: 10 },
    });
    expect(fBig.text).toContain("!big ord-001");
    expect(fBig.envelope.boundary?.shown).toBe(1);
    expect(fBig.envelope.boundary?.after).toBe("ord-001");

    const fUp = codec.frame({
      scope,
      prev: null,
      curr: { state: s1, cas: "v1", entities: turn1Entities, upstreamTruncated: true },
      view: { fields: ["status", "ship", "items"], budget: 75 },
    });
    expect(fUp.envelope.boundary?.has_more).toBe(true);
    expect(fUp.text).toContain("2/20+");

    const currByKey = new Map<string, JsonObject>(f2.sliceEntities.map((e): [string, JsonObject] => [String(e["id"]), e]));
    expect(applyKeyedOpsToSlice(f1.sliceEntities, f2.envelope.ops ?? [], currByKey, "id")).toStrictEqual(["ord-001", "ord-004"]);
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

  it("[CODEC-014] [CODEC-015] handles windowed CAS rotation without displacement and renders '>' reveals cleanly", () => {
    const codec = createCodec(makeShopPolicy(), { crypto: makeMockCrypto(), protocolVer: PROTOCOL_VERSION });
    const base = [
      makeOrder("ord-001", "vip", "open", 25, 100),
      makeOrder("ord-002", "std", "open", 40, 100),
      makeOrder("ord-003", "std", "open", 35, 100),
      makeOrder("ord-004", "std", "open", 18, 100),
    ];
    const s1 = codec.hashState(PROTOCOL_VERSION, base);
    for (const fields of [
      ["status", "ship", "items"],
      ["status", "ship", "items", "etaMin"],
    ] as const) {
      const f1 = codec.frame({
        scope: ORDERS_SCOPE,
        prev: null,
        curr: { state: s1, cas: "v1", entities: base },
        view: { fields: [...fields], budget: 75 },
      });
      const f2 = codec.frame({
        scope: ORDERS_SCOPE,
        prev: { state: s1, cas: "v1", entities: base, viewSig: parseToken(f1.token ?? "").viewSig },
        curr: { state: s1, cas: "v2", entities: base.map((e) => ({ ...e, updatedAt: 101 })) },
        view: { fields: [...fields], budget: 75 },
      });
      expect(f2.kind).toBe("unchanged");
      expect(f2.text).toBe("=:v2");
      expect(parseToken(f2.token ?? "").viewSig?.hop ?? 0).toBe(0);
    }

    const win = codec.frame({
      scope: ORDERS_SCOPE,
      prev: null,
      curr: { state: s1, cas: "v1", entities: base },
      view: { fields: ["status", "ship", "items"], budget: 75 },
    });
    const t2 = [...base, makeOrder("ord-001z", "vip", "open", 11, 200)];
    const s2 = codec.hashState(PROTOCOL_VERSION, t2);
    const rev = codec.frame({
      scope: ORDERS_SCOPE,
      prev: { state: s1, cas: "v1", entities: base, viewSig: parseToken(win.token ?? "").viewSig },
      curr: { state: s2, cas: "v2", entities: t2 },
      view: { fields: ["status", "ship", "items"], budget: 75 },
    });
    expect(rev.kind).toBe("delta");
    expect(rev.text).toMatch(/^> ord-001z /m);
    expect(rev.text).not.toMatch(/^\+ ord-001z /m);
    expect(rev.text).toMatch(/^< 1$/m);

    const steady = codec.frame({
      scope: ORDERS_SCOPE,
      prev: { state: s2, cas: "v2", entities: t2, viewSig: parseToken(rev.token ?? "").viewSig },
      curr: { state: s2, cas: "v2", entities: t2 },
      view: { fields: ["status", "ship", "items"], budget: 75 },
    });
    expect(steady.text).toBe("=");
    expect(steady.text).not.toMatch(/^< /m);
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

  it("[CODEC-020] [CODEC-022] [CODEC-023] handles volatile live views, window entrants, and open-schema d<Fields4> rotation", () => {
    const codec = createCodec(makeShopPolicy(), { crypto: makeMockCrypto(), protocolVer: PROTOCOL_VERSION });
    const prev = [
      makeOrder("ord-001", "vip", "open", 111, 100),
      makeOrder("ord-002", "std", "open", 111, 100),
      makeOrder("ord-003", "std", "open", 111, 100),
      makeOrder("ord-004", "std", "open", 111, 100),
    ];
    const state = codec.hashState(PROTOCOL_VERSION, prev);
    const f1 = codec.frame({
      scope: ORDERS_SCOPE,
      prev: null,
      curr: { state, cas: "v1", entities: prev },
      view: { fields: ["status", "items", "etaMin"], budget: 75 },
    });
    const tok1 = parseToken(f1.token ?? "");
    expect(
      codec.tryFrameUnchanged({
        scope: ORDERS_SCOPE,
        since: tok1,
        currState: state,
        currCas: "v1",
        view: { fields: ["status", "items", "etaMin"], budget: 75 },
      }),
    ).toBeNull();
    const pollSame = codec.frame({
      scope: ORDERS_SCOPE,
      prev: { state, cas: "v1", entities: prev, viewSig: tok1.viewSig },
      curr: { state, cas: "v1", entities: prev.map((e) => ({ ...e, etaMin: 222 })) },
      view: { fields: ["status", "items", "etaMin"], budget: 75 },
    });
    expect(pollSame.kind).toBe("delta");
    expect(pollSame.text).toContain("222");

    const g1 = codec.frame({
      scope: ORDERS_SCOPE,
      prev: null,
      curr: { state, cas: "v1", entities: prev },
      view: { fields: ["status", "items"], budget: 75 },
    });
    const widened = codec.frame({
      scope: ORDERS_SCOPE,
      prev: { state, cas: "v1", entities: prev, viewSig: parseToken(g1.token ?? "").viewSig },
      curr: { state, cas: "v1", entities: prev.map((e) => ({ ...e, etaMin: 444 })) },
      view: { fields: ["status", "items", "etaMin"], budget: 75 },
    });
    expect(widened.text).toContain("444");
    expect(widened.text).not.toContain("etaMin 111");

    const entBase = [
      makeOrder("ord-001", "vip", "pending", 25, 100),
      makeOrder("ord-002", "std", "pending", 40, 100),
      makeOrder("ord-003", "std", "pending", 35, 100),
      makeOrder("ord-004", "vip", "pending", 18, 100),
    ];
    const sEnt = codec.hashState(PROTOCOL_VERSION, entBase);
    const wEnt = codec.frame({
      scope: ORDERS_SCOPE,
      prev: null,
      curr: { state: sEnt, cas: "v1", entities: entBase },
      view: { fields: ["status", "ship", "items"], budget: 75 },
    });
    const afterDel = entBase.filter((e) => e["id"] !== "ord-004");
    const fEnt = codec.frame({
      scope: ORDERS_SCOPE,
      prev: { state: sEnt, cas: "v1", entities: entBase, viewSig: parseToken(wEnt.token ?? "").viewSig },
      curr: { state: codec.hashState(PROTOCOL_VERSION, afterDel), cas: "v2", entities: afterDel },
      view: { fields: ["status", "ship", "items"], budget: 75 },
    });
    expect(fEnt.text).toContain("- ord-004");
    expect(fEnt.text).toMatch(/^> ord-002 /m);
    expect(fEnt.text).not.toMatch(/^< /m);

    const demoted = entBase.map((e) => (e["id"] === "ord-004" ? { ...e, tier: "std" } : e));
    const fDemote = codec.frame({
      scope: ORDERS_SCOPE,
      prev: { state: sEnt, cas: "v1", entities: entBase, viewSig: parseToken(wEnt.token ?? "").viewSig },
      curr: { state: codec.hashState(PROTOCOL_VERSION, demoted), cas: "v2", entities: demoted },
      view: { fields: ["status", "ship", "items"], budget: 75 },
    });
    expect(fDemote.text).toMatch(/^> ord-002 /m);
    expect(fDemote.text).not.toMatch(/^< /m);

    const openPolicy = bindEntityPolicy("Task", {
      key: "id",
      identity: ["worker", "shift"],
      volatile: ["etaMin", "updatedAt"],
      secret: ["pin"],
      noise: ["reqId"],
      keyedMaps: { loads: "pallet" },
      priorityRanks: [{ path: "shift", map: { night: 0, day: 1 }, defaultRank: 2 }],
    });
    const openCodec = createCodec(openPolicy, { crypto: makeMockCrypto(), protocolVer: PROTOCOL_VERSION });
    const t1: EntityRecord[] = [
      makeTaskRecord("tsk-001", "night", "t1"),
      makeTaskRecord("tsk-002", "day", "t1"),
      makeTaskRecord("tsk-003", "day", "t1"),
      makeTaskRecord("tsk-004", "day", "t1"),
      ...Array.from({ length: 16 }, (_, i) => makeTaskRecord(`bulk-${String(i + 1).padStart(2, "0")}`, "day", "t1")),
    ];
    const view = { fields: ["status", "site", "loads", "etaMin"], budget: 75 };
    const sT1 = openCodec.hashState(PROTOCOL_VERSION, t1);
    const o1 = openCodec.frame({ scope: "tasksScope123456789012", prev: null, curr: { state: sT1, cas: "v1", entities: t1 }, view });
    const t2: EntityRecord[] = [
      makeTaskRecord("tsk-001", "night", "t1"),
      makeTaskRecord("tsk-002", "day", "t1"),
      makeTaskRecord("tsk-003", "day", "t1"),
      makeTaskRecord("tsk-004", "night", "t1"),
    ];
    const sT2 = openCodec.hashState(PROTOCOL_VERSION, t2);
    const o2 = openCodec.frame({
      scope: "tasksScope123456789012",
      prev: { state: sT1, cas: "v1", entities: t1, viewSig: parseToken(o1.token ?? "").viewSig },
      curr: { state: sT2, cas: "v2", entities: t2 },
      view,
    });
    const tokT2 = parseToken(o2.token ?? "");
    expect(tokT2.viewSig?.fieldsTag?.startsWith("d")).toBe(true);
    const o3 = openCodec.frame({
      scope: "tasksScope123456789012",
      prev: { state: sT2, cas: "v2", entities: t2, viewSig: tokT2.viewSig },
      curr: { state: sT2, cas: "v3", entities: t2.map((e) => (e["id"] === "tsk-001" ? { ...e, updatedAt: "t2" } : e)) },
      view,
    });
    expect(o3.kind).toBe("unchanged");
    expect(o3.text).toBe("=:v3");
    expect(o3.text).not.toMatch(/^< /m);
  });
});
