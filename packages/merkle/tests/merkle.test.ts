import { describe, expect, test } from "bun:test";
import { PROTOCOL_VERSION } from "@dyffr/contracts";
import { buildMerkleTrie, extractRepairSubtree } from "../src/index";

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
});
