import { describe, expect, test } from "bun:test";
import type { DiffOp, EntityPriority } from "@dyffr/contracts";
import { assertDomainErrorCode } from "../../../scripts/test-invariants";
import { formatDiffOpLineCore } from "../src/frame/json.core";
import {
  decodePointerToDotPathCore,
  extractEntityKeyCore,
  resolvePriorityCore,
  selectFieldsOnEntityCore,
  sliceAfterKeyCore,
  sliceToCutKeyCore,
  sortOrderedItemsCore,
} from "../src/frame/slicer.core";
import type { OrderedItem } from "../src/frame/slicer.types";
import { bindEntityPolicy, buildFrameJson } from "../src/index";

function orderedItem(key: string, priority = 0): OrderedItem<{ id: string }> {
  return { key, priority, raw: { id: key }, sync: {}, render: {}, selected: {} };
}

describe("@dyffr/codec frame formatting", () => {
  test("renders add, remove, delete, and hide diff lines with sorted attrs", () => {
    expect(formatDiffOpLineCore({ kind: "add", key: "o1", attrs: { qty: 2, tag: "x" } }, "id")).toBe('+ o1 qty=2 tag="x"');
    expect(formatDiffOpLineCore({ kind: "add", key: "o2", attrs: { id: "o2", n: 1 } }, "id")).toBe("+ o2 n=1");
    expect(formatDiffOpLineCore({ kind: "add", key: "o3", attrs: {} }, "id")).toBe("+ o3");
    expect(formatDiffOpLineCore({ kind: "remove", key: "o4" }, "id")).toBe("- o4");
    expect(formatDiffOpLineCore({ kind: "delete", key: "o5", pointer: "/ship/zip" }, "id")).toBe("~ o5 -/ship/zip");
    expect(formatDiffOpLineCore({ kind: "hide", count: 7 }, "id")).toBe("< 7");
  });

  test("serializes diff ops, precond, and boundary into frame JSON", () => {
    const ops: DiffOp[] = [
      { kind: "add", key: "a1", attrs: { qty: 1 } },
      { kind: "remove", key: "a2" },
      { kind: "delete", key: "a3", pointer: "/qty" },
      { kind: "reveal", key: "a4", attrs: { qty: 3 } },
      { kind: "hide", count: 4 },
    ];
    const json = buildFrameJson({
      token: null,
      kind: "delta",
      ops,
      precond: "stale",
      boundary: { shown: 3, total: 9, has_more: true, after: "a3" },
    });
    expect(JSON.parse(json)).toStrictEqual({
      token: null,
      kind: "delta",
      ops: [
        { kind: "add", key: "a1", attrs: { qty: 1 } },
        { kind: "remove", key: "a2" },
        { kind: "delete", key: "a3", pointer: "/qty" },
        { kind: "reveal", key: "a4", attrs: { qty: 3 } },
        { kind: "hide", count: 4 },
      ],
      precond: "stale",
      boundary: { shown: 3, total: 9, has_more: true, after: "a3" },
    });
  });
});

describe("@dyffr/codec slicer helpers", () => {
  test("selects dotted fields and decodes JSON pointers into dot paths", () => {
    const base = { id: "k1", meta: { id: "k1", extra: "e" }, ship: { city: "NYC", zip: "10001" } };
    expect(selectFieldsOnEntityCore("meta.id", base, ["meta.extra", "ship.city"])).toStrictEqual({
      meta: { id: "k1", extra: "e" },
      ship: { city: "NYC" },
    });
    expect(selectFieldsOnEntityCore("id", base, ["ship.zip"])).toStrictEqual({ id: "k1", ship: { zip: "10001" } });
    expect(selectFieldsOnEntityCore("id", base, undefined)).toBe(base);
    expect(selectFieldsOnEntityCore("id", base, [])).toBe(base);
    expect(decodePointerToDotPathCore("/ship/city")).toBe("ship.city");
    expect(decodePointerToDotPathCore("ship.city")).toBe("ship.city");
    expect(decodePointerToDotPathCore("/a~1b~0c")).toBe("a/b~c");
  });

  test("resolves priority from callbacks, lookup maps, and policy rank rules", () => {
    const raw = { id: "k1" };
    const sync = { tier: "vip", weight: 3 };
    const rules = [
      { path: "tier", map: { vip: 5, std: 1 } },
      { path: "missing.path", map: {}, defaultRank: 2 },
      { path: "weight", map: {} },
    ];
    expect(resolvePriorityCore(raw, sync, "k1", undefined, rules)).toBe(7);
    expect(resolvePriorityCore(raw, sync, "k1", undefined, [])).toBe(0);
    const asFn = ((entity: { id: string }) => entity.id.length + 8) as EntityPriority<{ id: string }>;
    expect(resolvePriorityCore(raw, sync, "k1", asFn, rules)).toBe(10);
    expect(resolvePriorityCore(raw, sync, "k1", { k1: 4 }, rules)).toBe(4);
    expect(resolvePriorityCore(raw, sync, "k1", { other: 4 }, rules)).toBe(0);
  });

  test("slices ordered items by after/cut keys with byte-order fallbacks", () => {
    const items = [orderedItem("a"), orderedItem("b"), orderedItem("c")];
    expect(sliceAfterKeyCore(items, undefined)).toBe(items);
    expect(sliceAfterKeyCore(items, "b").map((i) => i.key)).toStrictEqual(["c"]);
    expect(sliceAfterKeyCore(items, "aa").map((i) => i.key)).toStrictEqual(["b", "c"]);
    expect(sliceToCutKeyCore(items, undefined)).toBe(items);
    expect(sliceToCutKeyCore(items, "b").map((i) => i.key)).toStrictEqual(["a", "b"]);
    expect(sliceToCutKeyCore(items, "bb").map((i) => i.key)).toStrictEqual(["a", "b"]);
    expect(sortOrderedItemsCore([orderedItem("b", 1), orderedItem("a", 1), orderedItem("z", 0)]).map((i) => i.key)).toStrictEqual([
      "z",
      "a",
      "b",
    ]);
  });

  test("extracts dotted entity keys and rejects missing or non-string keys", async () => {
    const nested = bindEntityPolicy("Nested", { key: "meta.id" });
    expect(extractEntityKeyCore(nested, { meta: { id: "deep-1" } })).toBe("deep-1");
    await assertDomainErrorCode(() => {
      extractEntityKeyCore(nested, {});
    }, "INVALID_ENTITY_KEY");
    await assertDomainErrorCode(() => {
      extractEntityKeyCore(nested, { meta: 5 });
    }, "INVALID_ENTITY_KEY");
    await assertDomainErrorCode(() => {
      extractEntityKeyCore(nested, { meta: { id: 42 } });
    }, "INVALID_ENTITY_KEY");
    const deep = bindEntityPolicy("Deep", { key: "a.b.c" });
    expect(extractEntityKeyCore(deep, { a: { b: { c: "k" } } })).toBe("k");
    await assertDomainErrorCode(() => {
      extractEntityKeyCore(deep, { a: { b: "scalar" } });
    }, "INVALID_ENTITY_KEY");
  });
});
