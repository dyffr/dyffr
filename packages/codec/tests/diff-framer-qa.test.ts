import { describe, expect, it } from "bun:test";
import { createHmac } from "node:crypto";
import {
  type CompiledEntityPolicy,
  type CryptoProvider,
  type EntityRecord,
  PROTOCOL_VERSION,
  encodeBase64Url,
  encodeUtf8,
} from "@dyffr/contracts";
import { parseToken } from "@dyffr/viewsig";
import { CodecError, bindEntityPolicy, createCodec } from "../src/index";

function makeCodecCrypto(): CryptoProvider {
  const key = encodeUtf8("diff-framer-test-key-32-bytes-01");
  return {
    hmac: (val: string, fieldPath = ""): string => {
      const mac = new Uint8Array(
        createHmac("sha256", key)
          .update(encodeUtf8(`dyffr:v1:${fieldPath}\0${val}`))
          .digest(),
      );
      return `hmac:${encodeBase64Url(mac.subarray(0, 16))}`;
    },
  };
}

function makeShopPolicy(): CompiledEntityPolicy<EntityRecord> {
  return bindEntityPolicy(
    "order",
    {
      key: "id",
      volatile: ["etaMin", "updatedAt"],
      noise: ["reqId"],
      secret: ["cardToken"],
      keyedMaps: { items: "sku" },
      priorityRanks: [{ path: "tier", map: { vip: 0, std: 1 }, defaultRank: 2 }],
    },
    ["id", "tier", "status", "ship", "items", "etaMin", "updatedAt", "reqId", "cardToken"],
  );
}

function makeOrder(id: string, tier: "vip" | "std", status: string, etaMin: number, updatedAt: number): EntityRecord {
  return {
    id,
    tier,
    status,
    ship: `addr-${id}-payload-padding-to-size-window-cleanly`,
    items: [{ sku: `sku-${id}`, qty: 1 }],
    etaMin,
    updatedAt,
    reqId: `req-${id}`,
    cardToken: `sec-${id}`,
  };
}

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
});
