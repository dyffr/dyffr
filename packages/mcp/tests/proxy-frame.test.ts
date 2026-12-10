import { describe, expect, test } from "bun:test";
import type { JsonObject } from "@dyffr/contracts";
import { PROTOCOL_VERSION } from "@dyffr/contracts";
import { defaultApplyFrame, defaultComputeAttestation, parseHeaderToken, replaceTokenCas } from "../src/proxy-frame.core";

function mapOf(pairs: readonly (readonly [string, JsonObject])[]): Map<string, JsonObject> {
  return new Map(pairs);
}

describe("@dyffr/mcp wire frame parsing", () => {
  test("parses big snapshot frames with wire scalars, arrays, escapes, and quoted keys", () => {
    const prev = mapOf([["stale", { id: "stale" }]]);
    const frame = [
      "@tok/beef:3",
      "... trailer",
      '+ e1 name=Alice count=3 flag=true missing=null ratio=1.5 junk=abc tags=[a,b,] empty=[] quoted="x \\"y\\"" weird={"k"=5} meta={"a" x}',
      "!big e2 role=admin",
      "+ e3",
      "+ e4   name=Cara",
      '+ e6 label="open',
      "+ e7 tail=9 arr=[1,2",
    ].join("\n");
    const next = defaultApplyFrame(prev, frame, "id");
    expect(next.get("e1")).toStrictEqual({
      id: "e1",
      name: "Alice",
      count: 3,
      flag: true,
      missing: null,
      ratio: 1.5,
      junk: "abc",
      tags: ["a", "b"],
      empty: [],
      quoted: 'x "y"',
      weird: { k: 5 },
      meta: {},
    });
    expect(next.get("e2")).toStrictEqual({ id: "e2", role: "admin" });
    expect(next.get("e3")).toStrictEqual({ id: "e3" });
    expect(next.get("e4")).toStrictEqual({ id: "e4", name: "Cara" });
    expect(next.get("e6")).toStrictEqual({ id: "e6", label: '"open' });
    expect(next.get("e7")).toStrictEqual({ id: "e7", tail: 9, arr: [1, 2] });
    expect(next.has("stale")).toBe(false);
  });

  test("applies delta frames: hide, delete, collapse, upsert, and json-pointer ops", () => {
    const prev = mapOf([
      ["gone", { id: "gone", v: 1 }],
      ["tmp-1", { id: "tmp-1", v: 2 }],
      ["tmp-2", { id: "tmp-2", v: 3 }],
      ["e4", { id: "e4", status: "open", keep: 1 }],
      ["e5", { id: "e5", x: "scalar" }],
      ["e6", { id: "e6", b: "old" }],
      ["e7", { id: "e7", b: "old" }],
      ["e8", { id: "e8" }],
      ["keep", { id: "keep", v: 4 }],
      ["e9", { id: "e9", v: 5 }],
    ]);
    const frame = [
      "@delta:9",
      "< 2",
      "- gone",
      "- tmp* (2)",
      "- zebra* (x)",
      "+ e1 status=open",
      "> e9 note=fresh",
      "~ e3 +/a/b 42",
      "~ e3 +/a/c 7",
      "~ e4 -/status",
      "~ e5 +/x/deep 1",
      '~ e6 /b: "old"→"new"',
      "~ e7 /b: 1 2",
      "~ e8 bogus",
      "... trailer",
    ].join("\n");
    const next = defaultApplyFrame(prev, frame, "id");
    expect(next.has("gone")).toBe(false);
    expect(next.has("tmp-1")).toBe(false);
    expect(next.has("tmp-2")).toBe(false);
    expect(next.has("keep")).toBe(false);
    expect(next.get("e9")).toStrictEqual({ id: "e9", note: "fresh" });
    expect(next.get("e1")).toStrictEqual({ id: "e1", status: "open" });
    expect(next.get("e3")).toStrictEqual({ id: "e3", a: { b: 42, c: 7 } });
    expect(next.get("e4")).toStrictEqual({ id: "e4", keep: 1 });
    expect(next.get("e5")).toStrictEqual({ id: "e5", x: { deep: 1 } });
    expect(next.get("e6")).toStrictEqual({ id: "e6", b: "new" });
    expect(next.get("e7")).toStrictEqual({ id: "e7", b: "old" });
    expect(next.get("e8")).toStrictEqual({ id: "e8" });
    expect(prev.has("gone")).toBe(true);
    expect(prev.get("e4")).toStrictEqual({ id: "e4", status: "open", keep: 1 });
  });

  test("returns the previous state unchanged for equality and error headers", () => {
    const prev = mapOf([["e1", { id: "e1" }]]);
    expect(defaultApplyFrame(prev, "=", "id")).toBe(prev);
    expect(defaultApplyFrame(prev, "=:c9", "id")).toBe(prev);
    expect(defaultApplyFrame(prev, "?!", "id")).toBe(prev);
    expect(defaultApplyFrame(prev, "? partial\nmore", "id")).toBe(prev);
    expect(defaultApplyFrame(prev, "   ", "id")).toStrictEqual(prev);
  });

  test("replaces CAS segments in tokens and parses header tokens", () => {
    expect(replaceTokenCas("aa:bb~cc", "DD")).toBe("aa:DD~cc");
    expect(replaceTokenCas("aa:bb", "DD")).toBe("aa:DD");
    expect(replaceTokenCas("x:y:z~t", "w")).toBe("x:y:w~t");
    expect(replaceTokenCas("nocolon", "w")).toBe("nocolon");
    expect(parseHeaderToken("@tok1 extra")).toBe("tok1 extra");
    expect(parseHeaderToken("plain-line")).toBe(null);
    expect(parseHeaderToken("@")).toBe("");
  });

  test("[MCP-003] computes attestations over sorted entities including deep shared prefixes", () => {
    expect(defaultComputeAttestation([], "id", PROTOCOL_VERSION)).toBe("00000000:0");
    const single = defaultComputeAttestation([{ id: "e1", v: 1 }], "id", PROTOCOL_VERSION);
    expect(single.startsWith("00000000")).toBe(false);
    expect(single.endsWith(":1")).toBe(true);
    expect(single.length).toBe(10);
    const shared = "a".repeat(33);
    const deepX = `${shared}x`;
    const deepY = `${shared}y`;
    const attDeep = defaultComputeAttestation(
      [
        { id: deepX, v: 1 },
        { id: deepY, v: 2 },
      ],
      "id",
      PROTOCOL_VERSION,
    );
    expect(attDeep.endsWith(":2")).toBe(true);
    expect(attDeep.length).toBe(10);
    expect(attDeep).toBe(
      defaultComputeAttestation(
        [
          { id: deepY, v: 2 },
          { id: deepX, v: 1 },
        ],
        "id",
        PROTOCOL_VERSION,
      ),
    );
    const flat = defaultComputeAttestation(
      [
        { id: "b", v: 1 },
        { id: "a", v: 2 },
      ],
      "id",
      PROTOCOL_VERSION,
    );
    expect(flat.endsWith(":2")).toBe(true);
    expect(flat).not.toBe(attDeep);
    const bySku = defaultComputeAttestation([{ sku: "s1", price: 9 }], "sku", PROTOCOL_VERSION);
    expect(bySku.endsWith(":1")).toBe(true);
    const nested = defaultComputeAttestation(
      [
        { id: "aa", v: 1 },
        { id: "a", v: 2 },
        { id: "ab", v: 3 },
      ],
      "id",
      PROTOCOL_VERSION,
    );
    expect(nested.endsWith(":3")).toBe(true);
    expect(nested).toBe(
      defaultComputeAttestation(
        [
          { id: "ab", v: 3 },
          { id: "a", v: 2 },
          { id: "aa", v: 1 },
        ],
        "id",
        PROTOCOL_VERSION,
      ),
    );
  });
});
