import { describe, expect, test } from "bun:test";
import { PROTOCOL_VERSION } from "@dyffr/contracts";
import { parseToken } from "@dyffr/viewsig";
import { bindEntityPolicy, createCodec } from "../src/index";

const Policy = bindEntityPolicy(
  "Order",
  {
    key: "id",
    identity: ["tier"],
    volatile: ["etaMin", "ship.updatedAt"],
    secret: ["cardToken"],
    noise: ["reqId"],
    keyedMaps: { items: "sku" },
  },
  ["id", "tier", "status", "ship", "items", "etaMin", "cardToken", "reqId"],
);

const hmac = (v: string): string => `hmac:${v.toUpperCase()}`;

describe("@dyffr/codec framing & sync", () => {
  test("prevents double-HMAC, strips object keyedMaps, blocks nested-volatile fast path, collapses attested tombstones, and sorts attrs", () => {
    const codec = createCodec(Policy, { crypto: { hmac }, maxHop: 2, maxDeltaFraction: 0.6 });
    const e1 = {
      id: "ord-1",
      tier: "std",
      status: "pending",
      ship: { city: "NYC", updatedAt: "t1" },
      items: { s1: { sku: "s1", qty: 1 } },
      etaMin: 10,
      cardToken: "abc",
      reqId: "r1",
    };
    const e2 = {
      id: "ord-2",
      tier: "std",
      status: "pending",
      ship: { city: "SF", updatedAt: "t1" },
      items: [],
      etaMin: 20,
      cardToken: "def",
      reqId: "r2",
    };
    const s1 = codec.hashState(PROTOCOL_VERSION, [e1, e2]);

    const projectedPrev = [
      { ...e1, cardToken: hmac("abc") },
      { ...e2, cardToken: hmac("def") },
    ];
    const currNext = [{ ...e1, status: "packed" }, e2];
    const s2 = codec.hashState(PROTOCOL_VERSION, currNext);

    const delta = codec.frame({
      scope: "1234567890123456789012",
      prev: { state: s1, cas: "v1", entities: projectedPrev, viewSig: parseToken("12345678:v1~h2").viewSig, alreadyProjected: true },
      curr: { state: s2, cas: "v2", entities: currNext },
      view: { fields: ["status", "cardToken"] },
      hasAttestation: true,
    });
    expect(delta.kind).toBe("delta");
    expect(delta.text).toContain('~ ord-1 /status: "pending"→"packed"');
    expect(delta.text).not.toContain("cardToken");
    expect(delta.text).not.toContain("-/items");

    const unchanged = codec.tryFrameUnchanged({
      scope: "1234567890123456789012",
      since: parseToken(`${s2.slice(0, 8)}:v2~fQA,h2`),
      currState: s2,
      currCas: "v3",
      view: { fields: ["status"] },
    });
    expect(unchanged?.text).toBe("=:v3");

    const lastPage = codec.frame({
      scope: "1234567890123456789012",
      prev: null,
      curr: { state: s2, cas: "v2", entities: currNext },
      view: { after: "ord-1", budget: 1000 },
    });
    expect(lastPage.envelope.boundary).toBeUndefined();

    const snapShip = codec.frame({
      scope: "1234567890123456789012",
      prev: null,
      curr: { state: s2, cas: "v2", entities: currNext },
      view: { fields: ["ship"] },
    });
    expect(snapShip.text).not.toContain('sku="s1"');
    expect(
      codec.tryFrameUnchanged({
        scope: "1234567890123456789012",
        since: parseToken(snapShip.token ?? ""),
        currState: s2,
        currCas: "v3",
        view: { fields: ["ship"] },
      }),
    ).toBeNull();

    const spam = Array.from({ length: 16 }, (_, idx) => ({
      id: `spam-${String(idx)}`,
      tier: "std",
      status: "pending",
      ship: { city: "LA" },
      items: [],
      etaMin: 1,
      cardToken: "x",
      reqId: "r",
    }));
    const strictCodec = createCodec(Policy, { crypto: { hmac } });
    const collapseDelta = strictCodec.frame({
      scope: "1234567890123456789012",
      prev: { state: "prev0000", cas: "v1", entities: [e1, ...spam], viewSig: null },
      curr: { state: "curr0000", cas: "v2", entities: [e1] },
      view: {},
      hasAttestation: true,
    });
    expect(collapseDelta.kind).toBe("delta");
    expect(collapseDelta.text).toContain("- spam-* (16)");
  });
});
