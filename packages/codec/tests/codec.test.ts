import { describe, expect, test } from "bun:test";
import { PROTOCOL_VERSION } from "@dyffr/contracts";
import { parseToken } from "@dyffr/viewsig";
import { bindEntityPolicy, createCodec } from "../src/index";

const Policy = bindEntityPolicy(
  "Order",
  { key: "id", identity: ["tier"], volatile: ["etaMin"], secret: ["cardToken"], noise: ["reqId"], keyedMaps: { items: "sku" } },
  ["id", "tier", "status", "items", "etaMin", "cardToken", "reqId"],
);

const hmac = (v: string): string => `hmac:${v.toUpperCase()}`;

describe("@dyffr/codec framing & sync", () => {
  test("prevents double-HMAC, preserves prev priority, fixes =:<CAS>, narrowed fields, pagination EOF, and attested hop", () => {
    const codec = createCodec(Policy, { crypto: { hmac }, maxHop: 2, maxDeltaFraction: 0.6 });
    const e1 = { id: "ord-1", tier: "std", status: "pending", items: [{ sku: "s1", qty: 1 }], etaMin: 10, cardToken: "abc", reqId: "r1" };
    const e2 = { id: "ord-2", tier: "std", status: "pending", items: [], etaMin: 20, cardToken: "def", reqId: "r2" };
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
      since: parseToken(`${s2.slice(0, 8)}:v2~fIA,h2`),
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
  });
});
