import { describe, expect, it } from "bun:test";
import { type EntityRecord, PROTOCOL_VERSION } from "@dyffr/contracts";
import { parseToken } from "@dyffr/viewsig";
import { CodecError, bindEntityPolicy, createCodec } from "../src/index";
import { makeCodecCrypto, makeOrder, makeShopPolicy } from "./fixtures";

function runtimeFields(value: unknown): readonly string[] {
  return JSON.parse(JSON.stringify(value)) as readonly string[];
}

describe("CODEC-DIFF-AND-FRAMER-QA", () => {
  it("[CODEC-013] rejects null and non-array view.fields with typed CodecError instead of raw TypeError", () => {
    const policy = makeShopPolicy();
    const codec = createCodec(policy, { crypto: makeCodecCrypto(), protocolVer: PROTOCOL_VERSION });
    const scope = "ordersScope12345678901";
    const curr = [makeOrder("ord-001", "vip", "open", 25, 1)];
    const state = codec.hashState(PROTOCOL_VERSION, curr);
    const since = { scope, state, cas: "v1", viewSig: null };

    for (const rawFields of [null, "status"] as const) {
      const badFields = runtimeFields(rawFields);
      for (const fn of [
        () => codec.canTryUnchanged({ scope, since, view: { fields: badFields } }),
        () =>
          codec.tryFrameUnchanged({
            scope,
            since,
            currState: state,
            currCas: "v1",
            view: { fields: badFields },
          }),
      ]) {
        let err: unknown = null;
        try {
          fn();
        } catch (e) {
          err = e;
        }
        expect(err).toBeInstanceOf(CodecError);
        expect(err).not.toBeInstanceOf(TypeError);
      }
      let caught: unknown = null;
      try {
        codec.frame({
          scope,
          prev: null,
          curr: { state, cas: "v1", entities: curr },
          view: { fields: badFields },
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(CodecError);
      expect(caught).not.toBeInstanceOf(TypeError);
    }
  });

  it("[CODEC-014] windowed unchanged slice with rotated CAS emits =:<NewCAS> without hop or displacement", () => {
    const policy = makeShopPolicy();
    const codec = createCodec(policy, { crypto: makeCodecCrypto(), protocolVer: PROTOCOL_VERSION });
    const scope = "ordersScope12345678901";
    const base = [
      makeOrder("ord-001", "vip", "open", 25, 100),
      makeOrder("ord-002", "std", "open", 40, 100),
      makeOrder("ord-003", "std", "open", 35, 100),
      makeOrder("ord-004", "std", "open", 18, 100),
    ];
    const state = codec.hashState(PROTOCOL_VERSION, base);
    for (const fields of [
      ["status", "ship", "items"],
      ["status", "ship", "items", "etaMin"],
    ] as const) {
      const f1 = codec.frame({ scope, prev: null, curr: { state, cas: "v1", entities: base }, view: { fields: [...fields], budget: 75 } });
      const tok1 = parseToken(f1.token ?? "");
      const f2 = codec.frame({
        scope,
        prev: { state, cas: "v1", entities: base, viewSig: tok1.viewSig },
        curr: { state, cas: "v2", entities: base.map((e) => ({ ...e, updatedAt: 101 })) },
        view: { fields: [...fields], budget: 75 },
      });
      expect(f2.kind).toBe("unchanged");
      expect(f2.text).toBe("=:v2");
      expect(parseToken(f2.token ?? "").viewSig?.hop ?? 0).toBe(0);
    }
  });

  it("[CODEC-015] window reveal renders '>' wire line (never '+') and omits '< N' when zero displaced", () => {
    const policy = makeShopPolicy();
    const codec = createCodec(policy, { crypto: makeCodecCrypto(), protocolVer: PROTOCOL_VERSION });
    const scope = "ordersScope12345678901";
    const t1 = [
      makeOrder("ord-001", "vip", "open", 25, 100),
      makeOrder("ord-002", "std", "open", 40, 100),
      makeOrder("ord-003", "std", "open", 35, 100),
      makeOrder("ord-004", "std", "open", 18, 100),
    ];
    const s1 = codec.hashState(PROTOCOL_VERSION, t1);
    const f1 = codec.frame({
      scope,
      prev: null,
      curr: { state: s1, cas: "v1", entities: t1 },
      view: { fields: ["status", "ship", "items"], budget: 75 },
    });
    const tok1 = parseToken(f1.token ?? "");
    const t2 = [...t1, makeOrder("ord-001z", "vip", "open", 11, 200)];
    const s2 = codec.hashState(PROTOCOL_VERSION, t2);
    const f2 = codec.frame({
      scope,
      prev: { state: s1, cas: "v1", entities: t1, viewSig: tok1.viewSig },
      curr: { state: s2, cas: "v2", entities: t2 },
      view: { fields: ["status", "ship", "items"], budget: 75 },
    });
    expect(f2.kind).toBe("delta");
    expect(f2.text).toMatch(/^> ord-001z /m);
    expect(f2.text).not.toMatch(/^\+ ord-001z /m);
    expect(f2.text).toMatch(/^< 1$/m);

    const steady = codec.frame({
      scope,
      prev: { state: s2, cas: "v2", entities: t2, viewSig: parseToken(f2.token ?? "").viewSig },
      curr: { state: s2, cas: "v2", entities: t2 },
      view: { fields: ["status", "ship", "items"], budget: 75 },
    });
    expect(steady.text).toBe("=");
    expect(steady.text).not.toMatch(/^< /m);
  });

  it("[CODEC-016] full codec.frame collapses >=16 zero-survivor deletes into '- spam-* (16)' without snapshot promotion", () => {
    const policy = makeShopPolicy();
    const codec = createCodec(policy, { crypto: makeCodecCrypto(), protocolVer: PROTOCOL_VERSION });
    const scope = "ordersScope12345678901";
    const survivors = [1, 2, 3, 4].map((i) => makeOrder(`ord-00${String(i)}`, i === 1 ? "vip" : "std", "open", 25, 100));
    const spams = Array.from({ length: 16 }, (_, i) => makeOrder(`spam-${String(i + 1).padStart(2, "0")}`, "std", "open", 99, 100));
    const t1 = [...survivors, ...spams];
    const s1 = codec.hashState(PROTOCOL_VERSION, t1);
    const f1 = codec.frame({ scope, prev: null, curr: { state: s1, cas: "v1", entities: t1 }, view: { fields: ["status"] } });
    const tok1 = parseToken(f1.token ?? "");
    const f2 = codec.frame({
      scope,
      prev: { state: s1, cas: "v1", entities: t1, viewSig: tok1.viewSig },
      curr: { state: codec.hashState(PROTOCOL_VERSION, survivors), cas: "v2", entities: survivors },
      view: { fields: ["status"] },
    });
    expect(f2.kind).toBe("delta");
    expect(f2.text).toContain("- spam-* (16)");
    expect(f2.text).not.toContain("+ ord-001");
  });

  it("[CODEC-019] pure field widening below 0.7x threshold emits ~ +/field delta ops instead of snapshot", () => {
    const policy = makeShopPolicy();
    const codec = createCodec(policy, { crypto: makeCodecCrypto(), protocolVer: PROTOCOL_VERSION });
    const scope = "ordersScope12345678901";
    const orders: EntityRecord[] = [
      ...[1, 2, 3, 4].map((i) => makeOrder(`ord-00${String(i)}`, i === 1 ? "vip" : "std", "open", 25, 100)),
      ...Array.from({ length: 16 }, (_, i) => makeOrder(`spam-${String(i + 1).padStart(2, "0")}`, "std", "open", 99, 100)),
    ];
    const state = codec.hashState(PROTOCOL_VERSION, orders);
    const f1 = codec.frame({ scope, prev: null, curr: { state, cas: "v1", entities: orders }, view: { fields: ["status"] } });
    const tok1 = parseToken(f1.token ?? "");
    const f2 = codec.frame({
      scope,
      prev: { state, cas: "v1", entities: orders, viewSig: tok1.viewSig },
      curr: { state, cas: "v1", entities: orders },
      view: { fields: ["status", "tier"] },
    });
    expect(f2.kind).toBe("delta");
    expect(f2.text).toContain('~ ord-001 +/tier "vip"');
    expect(f2.text).not.toContain("+ ord-001");
  });

  it("[CODEC-020] volatile field in view.fields disables unchanged shortcut when CAS is unchanged and renders live values", () => {
    const policy = makeShopPolicy();
    const codec = createCodec(policy, { crypto: makeCodecCrypto(), protocolVer: PROTOCOL_VERSION });
    const scope = "ordersScope12345678901";
    const prev = [
      makeOrder("ord-001", "vip", "open", 111, 100),
      makeOrder("ord-002", "std", "open", 111, 100),
      makeOrder("ord-003", "std", "open", 111, 100),
      makeOrder("ord-004", "std", "open", 111, 100),
    ];
    const state = codec.hashState(PROTOCOL_VERSION, prev);

    const f1 = codec.frame({
      scope,
      prev: null,
      curr: { state, cas: "v1", entities: prev },
      view: { fields: ["status", "items", "etaMin"], budget: 75 },
    });
    const tok1 = parseToken(f1.token ?? "");
    const drifted = prev.map((e) => ({ ...e, etaMin: 222 }));
    expect(
      codec.tryFrameUnchanged({
        scope,
        since: tok1,
        currState: state,
        currCas: "v1",
        view: { fields: ["status", "items", "etaMin"], budget: 75 },
      }),
    ).toBeNull();
    const pollSameFields = codec.frame({
      scope,
      prev: { state, cas: "v1", entities: prev, viewSig: tok1.viewSig },
      curr: { state, cas: "v1", entities: drifted },
      view: { fields: ["status", "items", "etaMin"], budget: 75 },
    });
    expect(pollSameFields.kind).toBe("delta");
    expect(pollSameFields.text).not.toBe("=");
    expect(pollSameFields.text).toContain("222");

    const g1 = codec.frame({
      scope,
      prev: null,
      curr: { state, cas: "v1", entities: prev },
      view: { fields: ["status", "items"], budget: 75 },
    });
    const liveWidened = prev.map((e) => ({ ...e, etaMin: 444 }));
    const widened = codec.frame({
      scope,
      prev: { state, cas: "v1", entities: prev, viewSig: parseToken(g1.token ?? "").viewSig },
      curr: { state, cas: "v1", entities: liveWidened },
      view: { fields: ["status", "items", "etaMin"], budget: 75 },
    });
    expect(widened.text).toContain("444");
    expect(widened.text).not.toContain("etaMin 111");
  });

  it("[CODEC-021] trailer-less delta with >=2 changed entities below 30% threshold stays delta instead of snapshot", () => {
    const policy = makeShopPolicy();
    const codec = createCodec(policy, { crypto: makeCodecCrypto(), protocolVer: PROTOCOL_VERSION });
    const scope = "ordersScope12345678901";
    const base: EntityRecord[] = [
      ...[1, 2, 3, 4].map((i) => makeOrder(`ord-00${String(i)}`, i === 1 ? "vip" : "std", "pending", 25, 100)),
      ...Array.from({ length: 16 }, (_, i) => makeOrder(`spam-${String(i + 1).padStart(2, "0")}`, "std", "pending", 99, 100)),
    ];
    const s1 = codec.hashState(PROTOCOL_VERSION, base);
    const changed = base.map((e) => (e["id"] === "ord-002" || e["id"] === "ord-003" ? { ...e, status: "packed" } : e));
    const s2 = codec.hashState(PROTOCOL_VERSION, changed);
    const conflictFrame = codec.frame({
      scope,
      prev: { state: s1, cas: "v1", entities: base, viewSig: null },
      curr: { state: s2, cas: "v2", entities: changed },
      view: {},
    });
    expect(conflictFrame.kind).toBe("delta");
    expect(conflictFrame.text).toContain("~ ord-002 /status:");
    expect(conflictFrame.text).toContain("~ ord-003 /status:");
    expect(conflictFrame.text).not.toContain("+ ord-001");
  });

  it("[CODEC-022] window entrant sorting inside prior cutKey emits '>' reveal and suppresses spurious '< N'", () => {
    const policy = makeShopPolicy();
    const codec = createCodec(policy, { crypto: makeCodecCrypto(), protocolVer: PROTOCOL_VERSION });
    const scope = "ordersScope12345678901";
    const t1: EntityRecord[] = [
      makeOrder("ord-001", "vip", "pending", 25, 100),
      makeOrder("ord-002", "std", "pending", 40, 100),
      makeOrder("ord-003", "std", "pending", 35, 100),
      makeOrder("ord-004", "vip", "pending", 18, 100),
    ];
    const s1 = codec.hashState(PROTOCOL_VERSION, t1);
    const f1 = codec.frame({
      scope,
      prev: null,
      curr: { state: s1, cas: "v1", entities: t1 },
      view: { fields: ["status", "ship", "items"], budget: 75 },
    });
    expect(f1.sliceEntities.map((e) => e["id"])).toStrictEqual(["ord-001", "ord-004"]);
    const tok1 = parseToken(f1.token ?? "");
    expect(tok1.viewSig?.cutKey).toBe("ord-004");

    const t2 = t1.filter((e) => e["id"] !== "ord-004");
    const s2 = codec.hashState(PROTOCOL_VERSION, t2);
    const f2 = codec.frame({
      scope,
      prev: { state: s1, cas: "v1", entities: t1, viewSig: tok1.viewSig },
      curr: { state: s2, cas: "v2", entities: t2 },
      view: { fields: ["status", "ship", "items"], budget: 75 },
    });
    expect(f2.kind).toBe("delta");
    expect(f2.text).toContain("- ord-004");
    expect(f2.text).toMatch(/^> ord-002 /m);
    expect(f2.text).not.toMatch(/^< /m);
  });

  it("[CODEC-023] open-schema d<Fields4> widened slice emits =:<NewCAS> without false displacement after priority shift", () => {
    const openPolicy = bindEntityPolicy("Task", {
      key: "id",
      identity: ["worker", "shift"],
      volatile: ["etaMin", "updatedAt"],
      secret: ["pin"],
      noise: ["reqId"],
      keyedMaps: { loads: "pallet" },
      priorityRanks: [{ path: "shift", map: { night: 0, day: 1 }, defaultRank: 2 }],
    });
    const codec = createCodec(openPolicy, { crypto: makeCodecCrypto(), protocolVer: PROTOCOL_VERSION });
    const scope = "tasksScope123456789012";
    const mkTask = (id: string, shift: "night" | "day", updatedAt: string): EntityRecord => ({
      id,
      worker: `w-${id}`,
      shift,
      status: "pending",
      site: { bay: `bay-padding-${id}-0001`, note: "" },
      loads: { [`plt-${id}`]: { qty: 1, weight: 50 } },
      etaMin: 25,
      updatedAt,
      pin: `pin-${id}`,
      reqId: `req-${id}`,
    });
    const t1: EntityRecord[] = [
      mkTask("tsk-001", "night", "t1"),
      mkTask("tsk-002", "day", "t1"),
      mkTask("tsk-003", "day", "t1"),
      mkTask("tsk-004", "day", "t1"),
      ...Array.from({ length: 16 }, (_, i) => mkTask(`bulk-${String(i + 1).padStart(2, "0")}`, "day", "t1")),
    ];
    const view = { fields: ["status", "site", "loads", "etaMin"], budget: 75 };
    const s1 = codec.hashState(PROTOCOL_VERSION, t1);
    const f1 = codec.frame({ scope, prev: null, curr: { state: s1, cas: "v1", entities: t1 }, view });
    const t2: EntityRecord[] = [
      mkTask("tsk-001", "night", "t1"),
      mkTask("tsk-002", "day", "t1"),
      mkTask("tsk-003", "day", "t1"),
      mkTask("tsk-004", "night", "t1"),
    ];
    const s2 = codec.hashState(PROTOCOL_VERSION, t2);
    const f2 = codec.frame({
      scope,
      prev: { state: s1, cas: "v1", entities: t1, viewSig: parseToken(f1.token ?? "").viewSig },
      curr: { state: s2, cas: "v2", entities: t2 },
      view,
    });
    const tok2 = parseToken(f2.token ?? "");
    expect(tok2.viewSig?.fieldsTag?.startsWith("d")).toBe(true);
    const t3 = t2.map((e) => (e["id"] === "tsk-001" ? { ...e, updatedAt: "t2" } : e));
    const f3 = codec.frame({
      scope,
      prev: { state: s2, cas: "v2", entities: t2, viewSig: tok2.viewSig },
      curr: { state: s2, cas: "v3", entities: t3 },
      view,
    });
    expect(f3.kind).toBe("unchanged");
    expect(f3.text).toBe("=:v3");
    expect(f3.text).not.toMatch(/^< /m);
  });
});
