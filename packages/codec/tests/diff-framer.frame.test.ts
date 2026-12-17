import { describe, expect, it } from "bun:test";
import { type EntityRecord, type JsonObject, PROTOCOL_VERSION } from "@dyffr/contracts";
import { parseToken } from "@dyffr/viewsig";
import { makeMockCrypto, makeTaskRecord } from "../../../scripts/test-helpers";
import { bindEntityPolicy, createCodec } from "../src/index";
import { ORDERS_SCOPE, applyKeyedOpsToSlice } from "./diff-framer.helpers";
import { makeOrder, makeShopPolicy } from "./fixtures";

describe("CODEC-DIFF-FRAMER-FRAMING", () => {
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
