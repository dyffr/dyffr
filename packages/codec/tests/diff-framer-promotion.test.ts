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
import { createFieldsRegistry, encodeFieldsTag, parseToken } from "@dyffr/viewsig";
import { bindEntityPolicy, createCodec } from "../src/index";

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

describe("CODEC-FRAMER-PROMOTION", () => {
  it("[CODEC-011] promotes to Snapshot at MaxDepth=5 hop ceiling", () => {
    const policy = makeShopPolicy();
    const reg = createFieldsRegistry();
    const codec = createCodec(policy, {
      crypto: makeCodecCrypto(),
      protocolVer: PROTOCOL_VERSION,
      maxHop: 5,
      fieldsRegistry: reg,
    });
    const scope = "bulkScope1234567890123";

    let prevEntities = mkDataset(0, "s0");
    let prevState = codec.hashState(PROTOCOL_VERSION, prevEntities);
    let prevFrame = codec.frame({
      scope,
      prev: null,
      curr: { state: prevState, cas: "v0", entities: prevEntities },
      view: {},
    });
    for (let step = 1; step <= 4; step++) {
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

    const hop5Entities = mkDataset(1, "s5");
    const hop5State = codec.hashState(PROTOCOL_VERSION, hop5Entities);
    const hop5Frame = codec.frame({
      scope,
      prev: { state: prevState, cas: "v4", entities: prevEntities, viewSig: parseToken(prevFrame.token ?? "").viewSig },
      curr: { state: hop5State, cas: "v5", entities: hop5Entities },
      view: {},
    });
    expect(hop5Frame.kind).toBe("delta");
    expect(parseToken(hop5Frame.token ?? "").viewSig?.hop).toBe(5);

    const hop6Entities = mkDataset(1, "s6");
    const hop6State = codec.hashState(PROTOCOL_VERSION, hop6Entities);
    const hop6Frame = codec.frame({
      scope,
      prev: { state: hop5State, cas: "v5", entities: hop5Entities, viewSig: parseToken(hop5Frame.token ?? "").viewSig },
      curr: { state: hop6State, cas: "v6", entities: hop6Entities },
      view: {},
    });
    expect(hop6Frame.kind).toBe("snapshot");
    expect(parseToken(hop6Frame.token ?? "").viewSig?.hop ?? 0).toBe(0);
  });

  it("[CODEC-011] promotes on touched>=0.30, heavy deltas, unknown fields tags, and ignores volatile in priority", () => {
    const policy = makeShopPolicy();
    const reg = createFieldsRegistry();
    const codec = createCodec(policy, {
      crypto: makeCodecCrypto(),
      protocolVer: PROTOCOL_VERSION,
      maxHop: 5,
      fieldsRegistry: reg,
    });
    const scope = "bulkScope1234567890123";

    const base100 = mkDataset(0, "base");
    const baseState = codec.hashState(PROTOCOL_VERSION, base100);
    const d29 = mkDataset(29, "m29");
    const f29 = codec.frame({
      scope,
      prev: { state: baseState, cas: "v0", entities: base100, viewSig: { hop: 0 } },
      curr: { state: codec.hashState(PROTOCOL_VERSION, d29), cas: "v1", entities: d29 },
      view: {},
    });
    expect(f29.kind).toBe("delta");

    const d30 = mkDataset(30, "m30");
    const f30 = codec.frame({
      scope,
      prev: { state: baseState, cas: "v0", entities: base100, viewSig: { hop: 0 } },
      curr: { state: codec.hashState(PROTOCOL_VERSION, d30), cas: "v2", entities: d30 },
      view: {},
    });
    expect(f30.kind).toBe("snapshot");

    const heavyPrev: EntityRecord[] = [
      {
        id: "h-1",
        tier: "std",
        status: "a",
        ship: "s",
        items: Array.from({ length: 20 }, (_, i) => ({ sku: `k-${i}`, qty: 1 })),
        etaMin: 1,
        updatedAt: 1,
        reqId: "r",
        cardToken: "c",
      },
    ];
    const heavyCurr: EntityRecord[] = [
      {
        id: "h-1",
        tier: "std",
        status: "b",
        ship: "s2",
        items: Array.from({ length: 20 }, (_, i) => ({ sku: `n-${i}`, qty: 9 })),
        etaMin: 1,
        updatedAt: 2,
        reqId: "r2",
        cardToken: "c",
      },
    ];
    const heavyFrame = codec.frame({
      scope,
      prev: { state: codec.hashState(PROTOCOL_VERSION, heavyPrev), cas: "hv1", entities: heavyPrev, viewSig: { hop: 0 } },
      curr: { state: codec.hashState(PROTOCOL_VERSION, heavyCurr), cas: "hv2", entities: heavyCurr },
      view: {},
    });
    expect(heavyFrame.kind).toBe("snapshot");

    const unknownTag = encodeFieldsTag(["status", "ship"], ["status"], false);
    const uninvertible = codec.frame({
      scope,
      prev: { state: baseState, cas: "v0", entities: base100, viewSig: { fieldsTag: unknownTag, hop: 0 } },
      curr: { state: codec.hashState(PROTOCOL_VERSION, d29), cas: "v1", entities: d29 },
      view: { fields: ["status"], fieldsRegistry: createFieldsRegistry() },
    });
    expect(uninvertible.kind).toBe("snapshot");

    const sliceA = codec.slice({
      entities: [makeOrderLocal("ord-1", "std", "open", 25, 1), makeOrderLocal("ord-2", "std", "open", 99, 2)],
      viewSig: null,
      priority: (e) => (e["etaMin"] === 25 ? 0 : 1),
    });
    const sliceB = codec.slice({
      entities: [makeOrderLocal("ord-1", "std", "open", 99, 1), makeOrderLocal("ord-2", "std", "open", 25, 2)],
      viewSig: null,
      priority: (e) => (e["etaMin"] === 25 ? 0 : 1),
    });
    expect(sliceA.map((e) => e["id"])).toStrictEqual(["ord-1", "ord-2"]);
    expect(sliceB.map((e) => e["id"])).toStrictEqual(["ord-1", "ord-2"]);
  });
});

function makeOrderLocal(id: string, tier: "vip" | "std", status: string, etaMin: number, updatedAt: number): EntityRecord {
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
