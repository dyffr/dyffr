import { describe, expect, test } from "bun:test";
import { PROTOCOL_VERSION } from "@dyffr/contracts";
import {
  bindEntityPolicy,
  blake3Hash,
  computeCasDigest,
  computeSchemaHash,
  computeScope,
  computeStateDigest,
  decodeCanonicalCbor,
  defaultBlake3Hasher,
  encodeCanonicalCbor,
  toBase64UrlPrefix,
} from "../src/index";

function encodeUtf8Bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe("@dyffr/codec wire helpers", () => {
  test("canonical CBOR round-trips nested JSON values", () => {
    const value = { b: [1, -5000, "txt", null, true], a: { k: "v", n: [] } };
    const bytes = encodeCanonicalCbor(value);
    expect(decodeCanonicalCbor(bytes)).toStrictEqual(value);
    const reordered = { a: { k: "v", n: [] }, b: [1, -5000, "txt", null, true] };
    expect(toBase64UrlPrefix(encodeCanonicalCbor(reordered), 12)).toBe(toBase64UrlPrefix(bytes, 12));
    expect(toBase64UrlPrefix(bytes).length).toBeGreaterThan(12);
  });

  test("digest helpers produce deterministic base64url prefixes", () => {
    const data = encodeUtf8Bytes("dyffr-digest-input");
    const h1 = blake3Hash(data);
    const h2 = blake3Hash(data, defaultBlake3Hasher);
    expect(toBase64UrlPrefix(h1, 16)).toBe(toBase64UrlPrefix(h2, 16));
    expect(h1.length).toBe(16);
    const cas = computeCasDigest([
      ["k", "v"],
      ["a", "b"],
    ]);
    expect(cas.length).toBeGreaterThan(8);
    const policy = bindEntityPolicy("Order", { key: "id", secret: ["cardToken"] }, ["id", "cardToken"]);
    const schemaHash = computeSchemaHash(policy);
    expect(schemaHash.length).toBe(22);
    const scope = computeScope(
      PROTOCOL_VERSION,
      "orders",
      { status: "packed" },
      { principal: "staff-1", scope: "fulfillment" },
      schemaHash,
    );
    expect(scope.length).toBe(22);
    const digest = computeStateDigest(PROTOCOL_VERSION, [{ id: "a" }, { id: "b" }]);
    expect(digest.length).toBe(22);
  });

  test("digest prefixes stay stable for zeroed buffers", () => {
    const badDigest = new Uint8Array(32);
    expect(toBase64UrlPrefix(badDigest, 8).length).toBe(8);
  });

  test("schema hash incorporates keyed maps and rank rules with and without default rank", () => {
    const ranked = bindEntityPolicy(
      "Ranked",
      {
        key: "id",
        keyedMaps: { items: "sku", tags: "tid" },
        priorityRanks: [
          { path: "tier", map: { vip: 5 }, defaultRank: 2 },
          { path: "zone", map: { east: 3 } },
        ],
      },
      ["id", "items", "tags"],
    );
    const hashed = computeSchemaHash(ranked);
    expect(hashed.length).toBe(22);
    expect(computeSchemaHash(ranked)).toBe(hashed);
    const unranked = bindEntityPolicy("Ranked", { key: "id", keyedMaps: { items: "sku", tags: "tid" } }, ["id", "items", "tags"]);
    expect(computeSchemaHash(unranked)).not.toBe(hashed);
    const plain = bindEntityPolicy("Ranked", { key: "id" }, ["id"]);
    expect(computeSchemaHash(plain)).not.toBe(hashed);
  });
});
