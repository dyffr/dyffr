import { describe, expect, test } from "bun:test";
import { PROTOCOL_VERSION } from "@dyffr/contracts";
import { assertDomainErrorCode, assertMetamorphic, assertProperty } from "../../../scripts/test-invariants";
import {
  type MerkleAttestation,
  buildMerkleTrie,
  computeAttestation,
  extractRepairSubtree,
  parseHaveAttestation,
  verifyHaveAttestation,
} from "../src/index";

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
          .map((e) => e.id)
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
