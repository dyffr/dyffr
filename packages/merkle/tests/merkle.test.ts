import { describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { bindEntityPolicy, projectSync } from "@dyffr/codec";
import { PROTOCOL_VERSION } from "@dyffr/contracts";
import { type CryptoProvider, type EntityRecord, type JsonObject, encodeBase64Url, encodeUtf8 } from "@dyffr/contracts";
import { assertDomainErrorCode, assertMetamorphic, assertProperty } from "../../../scripts/test-invariants";
import {
  type MerkleAttestation,
  buildMerkleTrie,
  computeAttestation,
  extractRepairSubtree,
  parseHaveAttestation,
  verifyHaveAttestation,
} from "../src/index";

function makeMerkleCrypto(): CryptoProvider {
  const key = encodeUtf8("merkle-test-key-32-bytes-0123456");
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

describe("MERKLE-TRIE-ATTESTATION-REPAIR", () => {
  test("[MERKLE-001] Radix-16 Merkle trie root and count are permutation-invariant over pi_sync slices", async () => {
    const crypto = makeMerkleCrypto();
    const policy = bindEntityPolicy("order", { key: "id", volatile: ["etaMin"], noise: ["reqId"] }, ["id", "status", "etaMin", "reqId"]);
    const rawEntities: readonly EntityRecord[] = [
      { id: "ord-001", status: "open", etaMin: 25, reqId: "r1" },
      { id: "ord-002", status: "packed", etaMin: 18, reqId: "r2" },
      { id: "ord-003", status: "shipped", etaMin: 5, reqId: "r3" },
      { id: "alt-001", status: "open", etaMin: 30, reqId: "r4" },
    ];
    const sliceA: readonly JsonObject[] = [
      projectSync(policy, rawEntities[0] ?? {}, crypto),
      projectSync(policy, rawEntities[1] ?? {}, crypto),
    ];
    const sliceB: readonly JsonObject[] = [
      projectSync(policy, rawEntities[1] ?? {}, crypto),
      projectSync(policy, rawEntities[0] ?? {}, crypto),
    ];

    const trieA = buildMerkleTrie(PROTOCOL_VERSION, sliceA, "id");
    const trieB = buildMerkleTrie(PROTOCOL_VERSION, sliceB, "id");
    expect(trieA.root).toBe(trieB.root);
    expect(trieA.count).toBe(2);
    expect(trieB.count).toBe(2);

    const attA = computeAttestation(PROTOCOL_VERSION, sliceA, "id");
    expect(attA).toStrictEqual({ root: trieA.root, count: 2 });
    const parsedHave = parseHaveAttestation(`${attA.root}:${attA.count}`);
    expect(verifyHaveAttestation(attA, parsedHave)).toBe(true);
    expect(verifyHaveAttestation(attA, { root: attA.root, count: 1 })).toBe(false);

    const volDriftedSlice: readonly JsonObject[] = [
      projectSync(policy, { id: "ord-001", status: "open", etaMin: 99, reqId: "r9" }, crypto),
      projectSync(policy, { id: "ord-002", status: "packed", etaMin: 1, reqId: "r8" }, crypto),
    ];
    const attVolDrift = computeAttestation(PROTOCOL_VERSION, volDriftedSlice, "id");
    expect(attVolDrift).toStrictEqual(attA);

    const semChangedSlice: readonly JsonObject[] = [
      projectSync(policy, { id: "ord-001", status: "canceled", etaMin: 25, reqId: "r1" }, crypto),
      projectSync(policy, { id: "ord-002", status: "packed", etaMin: 18, reqId: "r2" }, crypto),
    ];
    const attSemChanged = computeAttestation(PROTOCOL_VERSION, semChangedSlice, "id");
    expect(attSemChanged.root).not.toBe(attA.root);

    const fullSync = rawEntities.map((e) => projectSync(policy, e, crypto));
    const fullTrie = buildMerkleTrie(PROTOCOL_VERSION, fullSync, "id");
    const repaired = extractRepairSubtree(fullTrie, "ord-001");
    expect(repaired.entities.map((e) => e["id"])).toStrictEqual(["ord-001"]);
    expect(buildMerkleTrie(PROTOCOL_VERSION, [], "id").root).toBe("00000000");

    await assertProperty(
      "merkle-permutation-invariance",
      3301,
      100,
      (rng) => rng.shuffle(fullSync),
      (shuffled) => {
        const permTrie = buildMerkleTrie(PROTOCOL_VERSION, shuffled, "id");
        expect(permTrie.root).toBe(fullTrie.root);
        expect(permTrie.count).toBe(fullTrie.count);
      },
    );
  });
});

describe("@dyffr/merkle", () => {
  test("handles short prefix keys cleanly and extracts repair subtree", () => {
    const trie = buildMerkleTrie(
      PROTOCOL_VERSION,
      [
        { id: "a", v: 1 },
        { id: "ab", v: 2 },
        { id: "b", v: 3 },
      ],
      "id",
    );
    expect(trie.count).toBe(3);
    const sub = extractRepairSubtree(trie, "a");
    expect(sub.entities.map((e) => e["id"])).toStrictEqual(["a", "ab"]);
    expect(sub.attestation.count).toBe(2);
  });

  test("handles empty trie, array-order invariance, and 100% tamper sensitivity", async () => {
    const empty = buildMerkleTrie(PROTOCOL_VERSION, [], "id");
    expect(empty.count).toBe(0);
    const emptyRepair = extractRepairSubtree(empty, "missing");
    expect(emptyRepair.entities).toStrictEqual([]);
    expect(emptyRepair.attestation.count).toBe(0);

    await assertProperty(
      "merkle-prefix-tamper",
      404,
      25,
      (rng) => {
        const keys = ["a1", "a2", "ab9", "b1", "c3", "c4"];
        const entities = rng
          .shuffle(keys)
          .slice(0, rng.nextInt(2, keys.length + 1))
          .map((id) => ({ id, v: rng.nextInt(1, 500) }));
        return { entities, prefix: rng.pick(["a", "ab", "c", "z"]) };
      },
      async ({ entities, prefix }) => {
        await assertMetamorphic(
          { entities },
          (b) => ({ entities: [...b.entities].toReversed() }),
          (att: MerkleAttestation) => `${att.root}:${att.count}`,
          (input) => extractRepairSubtree(buildMerkleTrie(PROTOCOL_VERSION, [...input.entities], "id"), "").attestation,
        );
        const full = buildMerkleTrie(PROTOCOL_VERSION, entities, "id");
        const repaired = extractRepairSubtree(full, prefix);
        const expectedIds = entities
          .map((e) => e["id"])
          .filter((id) => id.startsWith(prefix))
          .toSorted();
        expect(repaired.entities.map((e) => e["id"])).toStrictEqual(expectedIds);
        expect(repaired.attestation.count).toBe(expectedIds.length);
        const tampered = entities.map((e, i) => (i === 0 ? { ...e, v: e.v + 1 } : e));
        const tamperedAtt = extractRepairSubtree(buildMerkleTrie(PROTOCOL_VERSION, tampered, "id"), "").attestation;
        expect(tamperedAtt).not.toStrictEqual(extractRepairSubtree(full, "").attestation);
      },
    );
  });

  test("computes, verifies, and parses have-attestations", async () => {
    const entities = [
      { id: "a", v: 1 },
      { id: "b", v: 2 },
    ];
    const att = computeAttestation(PROTOCOL_VERSION, entities, "id");
    expect(verifyHaveAttestation(att, att)).toBe(true);
    expect(verifyHaveAttestation(att, { root: `${att.root}x`, count: att.count })).toBe(false);
    const parsed = parseHaveAttestation(`${att.root}:${att.count}`);
    expect(parsed?.count).toBe(att.count);
    expect(parsed?.root).toBe(att.root);
    await assertDomainErrorCode(() => {
      parseHaveAttestation("not-an-attestation");
    }, "INVALID_ATTESTATION");
    await assertDomainErrorCode(() => {
      parseHaveAttestation(`${att.root}:${att.count}:extra`);
    }, "INVALID_ATTESTATION");
    const subset = computeAttestation(PROTOCOL_VERSION, [entities[0] as { id: string; v: number }], "id");
    expect(verifyHaveAttestation(att, subset)).toBe(false);
  });

  test("collapses shared deep prefixes into terminal nodes beyond 64 nibbles", () => {
    const keys = Array.from({ length: 20 }, (_, i) => `p${"x".repeat(48)}${String(i).padStart(2, "0")}`);
    const entities = keys.map((k) => ({ id: k, v: k.length }));
    const trie = buildMerkleTrie(PROTOCOL_VERSION, entities, "id");
    expect(trie.count).toBe(20);
    expect(computeAttestation(PROTOCOL_VERSION, entities, "id")).toStrictEqual({ root: trie.root, count: 20 });
    const first = keys[0];
    if (first === undefined) throw new TypeError("keys must be non-empty");
    const sub = extractRepairSubtree(trie, first);
    expect(sub.entities.map((e) => e["id"])).toStrictEqual([first]);
    expect(sub.attestation.count).toBe(1);
    const deep = extractRepairSubtree(trie, `p${"x".repeat(48)}`);
    expect(deep.entities.length).toBe(20);
    expect(deep.attestation.root).toBe(trie.root);
  });

  test("rejects malformed attestation counts and entities without string keys", async () => {
    await assertDomainErrorCode(() => {
      parseHaveAttestation("abcdef12:x9");
    }, "INVALID_ATTESTATION");
    await assertDomainErrorCode(() => {
      buildMerkleTrie(PROTOCOL_VERSION, [{ id: 7 }], "id");
    }, "INVALID_ENTITY_KEY");
    await assertDomainErrorCode(() => {
      buildMerkleTrie(PROTOCOL_VERSION, [{}], "id");
    }, "INVALID_ENTITY_KEY");
  });
});
