import { describe, expect, it } from "bun:test";
import {
  type AuthzIdentity,
  type Blake3Hasher,
  type EntityRecord,
  type JsonObject,
  type JsonValue,
  PROTOCOL_VERSION,
  blake3Digest,
  bytesEqual,
  encodeUtf8,
  fromHex,
  isJsonArray,
  isJsonObject,
  toHex,
} from "@dyffr/contracts";
import { loadCoreVectors, makeMockCrypto } from "../../../scripts/test-helpers";
import {
  assertDomainErrorCode,
  assertIdempotent,
  assertMetamorphic,
  assertProperty,
  assertRoundTrip,
} from "../../../scripts/test-invariants";
import * as codecExports from "../src/index";
import {
  bindEntityPolicy,
  computeSchemaHash,
  computeScope,
  computeStateDigest,
  createCodec,
  createMemoryBaselineRing,
  decodeCanonicalCbor,
  encodeCanonicalCbor,
} from "../src/index";

function indexOfSubbytes(haystack: Uint8Array, needle: Uint8Array): number {
  for (let i = 0; i <= haystack.length - needle.length; i++) {
    let matched = true;
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) {
        matched = false;
        break;
      }
    }
    if (matched) return i;
  }
  return -1;
}

describe("CODEC-CBOR-AND-HASHING", () => {
  it("[CODEC-005] RFC 8949 canonical CBOR rejects NaN/Inf, normalizes -0.0, and sorts keys by UTF-8 NFC bytes", async () => {
    const negZero = encodeCanonicalCbor(-0.0);
    const posZero = encodeCanonicalCbor(0);
    expect(bytesEqual(negZero, posZero)).toBe(true);
    expect(Object.is(decodeCanonicalCbor(negZero), 0)).toBe(true);

    await assertDomainErrorCode(() => {
      encodeCanonicalCbor(Number.NaN);
    }, "INVALID_NUMBER");
    await assertDomainErrorCode(() => {
      encodeCanonicalCbor(Number.POSITIVE_INFINITY);
    }, "INVALID_NUMBER");
    await assertDomainErrorCode(() => {
      encodeCanonicalCbor(Number.NEGATIVE_INFINITY);
    }, "INVALID_NUMBER");

    const mapObj: JsonObject = { "\uD83D\uDE00": 2, "\uFF01": 1 };
    const encodedMap = encodeCanonicalCbor(mapObj);
    const bangBytes = encodeUtf8("\uFF01");
    const grinBytes = encodeUtf8("\uD83D\uDE00");
    expect(indexOfSubbytes(encodedMap, bangBytes)).toBeLessThan(indexOfSubbytes(encodedMap, grinBytes));

    const nfdObj: JsonObject = { "e\u0301": "cafe\u0301" };
    const nfcObj: JsonObject = { "\u00e9": "caf\u00e9" };
    expect(bytesEqual(encodeCanonicalCbor(nfdObj), encodeCanonicalCbor(nfcObj))).toBe(true);

    await assertProperty(
      "cbor-canonical-shuffle",
      7101,
      200,
      (rng) => {
        const keys = rng.shuffle(["alpha", "beta", "gamma", "\uFF01", "\uD83D\uDE00", "z"]);
        return keys.map((k, idx): readonly [string, JsonValue] => [k, idx - 2]);
      },
      (pairs) => {
        const objA: Record<string, JsonValue> = {};
        const objB: Record<string, JsonValue> = {};
        for (const [k, v] of pairs) objA[k] = v;
        for (const [k, v] of [...pairs].reverse()) objB[k] = v;
        const bytesA = encodeCanonicalCbor(objA);
        const bytesB = encodeCanonicalCbor(objB);
        expect(bytesEqual(bytesA, bytesB)).toBe(true);
        assertRoundTrip(encodeCanonicalCbor, decodeCanonicalCbor, objA);
      },
    );
  });

  it("[CODEC-006] computeScope and hashState are stable across permutations and volatile/noise drift", async () => {
    const crypto = makeMockCrypto();
    const policyV1 = bindEntityPolicy("order", { key: "id", volatile: ["etaMin"], noise: ["reqId"], secret: ["cardToken"] }, [
      "id",
      "status",
      "etaMin",
      "reqId",
      "cardToken",
    ]);
    const policyV2 = bindEntityPolicy("order", { key: "id", volatile: ["etaMin", "status"], noise: ["reqId"], secret: ["cardToken"] }, [
      "id",
      "status",
      "etaMin",
      "reqId",
      "cardToken",
    ]);
    const h1 = computeSchemaHash(policyV1);
    const h2 = computeSchemaHash(policyV2);
    expect(h1).not.toBe(h2);

    const authz: AuthzIdentity = { principal: "usr-1", scope: ["orders:read"] };
    const scope1 = await assertIdempotent((f: JsonValue) => computeScope(PROTOCOL_VERSION, "orders", f, authz, h1), {
      status: "pending",
      tags: ["vip", "fast"],
    });
    const scope2 = computeScope(PROTOCOL_VERSION, "orders", { status: "pending", tags: ["vip", "fast"] }, authz, h2);
    expect(scope1).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(scope1).not.toBe(scope2);

    const codec = createCodec(policyV1, { crypto, protocolVer: PROTOCOL_VERSION });
    const baseEntities: readonly EntityRecord[] = [
      { id: "ord-1", status: "open", etaMin: 10, reqId: "r-1", cardToken: "sec-1" },
      { id: "ord-2", status: "shipped", etaMin: 5, reqId: "r-2", cardToken: "sec-2" },
      { id: "ord-3", status: "open", etaMin: 20, reqId: "r-3", cardToken: "sec-3" },
    ];
    const baseState = codec.hashState(PROTOCOL_VERSION, baseEntities);
    expect(baseState).toMatch(/^[A-Za-z0-9_-]{22}$/);

    await assertMetamorphic(
      [...baseEntities],
      (list) =>
        [list[2], list[0], list[1]]
          .filter((item): item is EntityRecord => item !== undefined)
          .map((item, idx) => ({ ...item, etaMin: 900 + idx, reqId: `mut-${idx}` })),
      (digest: string): JsonValue => digest,
      (list) => codec.hashState(PROTOCOL_VERSION, list),
    );

    const customHasher: Blake3Hasher = (data: Uint8Array): Uint8Array => {
      const digest = new Uint8Array(blake3Digest(data, 16));
      digest[0] = (digest[0] ?? 0) ^ 0xff;
      return digest;
    };
    const customState = computeStateDigest(PROTOCOL_VERSION, [{ id: "ord-1", status: "open" }], customHasher);
    const defaultState = computeStateDigest(PROTOCOL_VERSION, [{ id: "ord-1", status: "open" }]);
    expect(customState).not.toBe(defaultState);

    const vec = loadCoreVectors();
    if (isJsonObject(vec["cbor"] ?? null)) {
      const cborVec = vec["cbor"];
      if (cborVec !== undefined && isJsonObject(cborVec)) {
        const rows = cborVec["valid"];
        if (rows !== undefined && isJsonArray(rows)) {
          for (const row of rows) {
            if (!isJsonObject(row)) continue;
            const input = row["input"];
            if (input === undefined) continue;
            expect(toHex(encodeCanonicalCbor(input))).toBe(String(row["hex"]));
            const rawHex = fromHex(String(row["hex"] ?? ""));
            expect(rawHex).not.toBeNull();
          }
        }
      }
    }
  });

  it("[CODEC-007] MemoryBaselineRing evicts bounded entries and degrades safely on ambiguous 8-char prefixes", () => {
    const ring = createMemoryBaselineRing<EntityRecord>({ maxEntriesPerScope: 4 });
    const scope = "scopeA0100000000000001";
    const states = [
      "state00100000000000001",
      "state00200000000000002",
      "state00300000000000003",
      "state00400000000000004",
      "state00500000000000005",
      "state00600000000000006",
    ];
    for (let i = 0; i < states.length; i++) {
      const st = states[i] ?? "";
      ring.put(PROTOCOL_VERSION, scope, st, [{ id: `ord-${i + 1}`, idx: i + 1 }]);
    }
    expect(ring.get(PROTOCOL_VERSION, scope, states[0] ?? "")).toBeNull();
    expect(ring.get(PROTOCOL_VERSION, scope, states[1] ?? "")).toBeNull();
    for (let i = 2; i < states.length; i++) {
      const st = states[i] ?? "";
      expect(ring.get(PROTOCOL_VERSION, scope, st)).toStrictEqual([{ id: `ord-${i + 1}`, idx: i + 1 }]);
      expect(ring.get(PROTOCOL_VERSION, scope.slice(0, 8), st.slice(0, 8))).toStrictEqual([{ id: `ord-${i + 1}`, idx: i + 1 }]);
    }

    const colScope = "scopeCol00000000000001";
    ring.put(PROTOCOL_VERSION, colScope, "dupPre11AAAAAAAAAAAAAA", [{ id: "a" }]);
    ring.put(PROTOCOL_VERSION, colScope, "dupPre11BBBBBBBBBBBBBB", [{ id: "b" }]);
    expect(ring.get(PROTOCOL_VERSION, colScope, "dupPre11")).toBeNull();
    expect(ring.get(PROTOCOL_VERSION, colScope, "dupPre11AAAAAAAAAAAAAA")).toStrictEqual([{ id: "a" }]);
  });

  it("[DAG-007] exports constructible MemoryBaselineRing class matching documentation", () => {
    const RingCtor = (codecExports as Record<string, unknown>)["MemoryBaselineRing"];
    expect(RingCtor).not.toBeUndefined();
    const Ctor = RingCtor as new (opts: { readonly maxEntriesPerScope: number }) => ReturnType<typeof createMemoryBaselineRing>;
    const ring = new Ctor({ maxEntriesPerScope: 4 });
    const scope = "scopeClass000000000001";
    const state = "stateClass000000000001";
    ring.put(PROTOCOL_VERSION, scope, state, [{ id: "ord-1" }]);
    expect(ring.get(PROTOCOL_VERSION, scope, state)).toStrictEqual([{ id: "ord-1" }]);
  });

  it("[CODEC-018] sorts entity keys by UTF-8 NFC byte order and rejects NFC-equivalent duplicate entity keys", async () => {
    const policy = bindEntityPolicy("order", { key: "id", volatile: ["etaMin"], noise: ["reqId"], secret: ["cardToken"] }, [
      "id",
      "status",
      "etaMin",
      "reqId",
      "cardToken",
    ]);
    const codec = createCodec(policy, { crypto: makeMockCrypto(), protocolVer: PROTOCOL_VERSION });
    const scope = "nfcScope00000000000001";
    const nfc1: EntityRecord = { id: "caf\u00E9-1", status: "nfc-one", etaMin: 5, reqId: "r1", cardToken: "c1" };
    const nfd2: EntityRecord = { id: "cafe\u0301-2", status: "nfd-two", etaMin: 5, reqId: "r2", cardToken: "c2" };
    const sliced = codec.slice({ entities: [nfd2, nfc1], viewSig: null });
    expect(sliced.map((e) => e["id"])).toStrictEqual(["caf\u00E9-1", "cafe\u0301-2"]);
    const orderedFrame = codec.frame({
      scope,
      prev: null,
      curr: { state: codec.hashState(PROTOCOL_VERSION, [nfd2, nfc1]), cas: "v1", entities: [nfd2, nfc1] },
      view: { fields: ["status"], budget: 100 },
    });
    expect(orderedFrame.text.indexOf("caf\u00E9-1")).toBeLessThan(orderedFrame.text.indexOf("cafe\u0301-2"));

    const dupEntities: readonly EntityRecord[] = [
      { id: "caf\u00E9", status: "nfc-entity", etaMin: 5, reqId: "r1", cardToken: "c1" },
      { id: "cafe\u0301", status: "nfd-entity", etaMin: 5, reqId: "r2", cardToken: "c2" },
    ];
    await assertDomainErrorCode(() => {
      codec.hashState(PROTOCOL_VERSION, dupEntities);
    }, "INVALID_CBOR");
    await assertDomainErrorCode(() => {
      codec.frame({
        scope,
        prev: null,
        curr: { state: "AAAAAAAAAAAAAAAAAAAAAA", cas: "v1", entities: dupEntities },
        view: { fields: ["status"] },
      });
    }, "INVALID_CBOR");
  });
});
