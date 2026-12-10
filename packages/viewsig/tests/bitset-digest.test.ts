import { describe, expect, test } from "bun:test";
import { createFieldsRegistry, decodeFieldsTag, encodeFieldsTag, formatToken, parseToken } from "../src/index";

const paths64 = Array.from({ length: 64 }, (_, i) => `attr${String(i).padStart(2, "0")}`);
const paths65 = Array.from({ length: 65 }, (_, i) => `attr${String(i).padStart(2, "0")}`);

describe("@dyffr/viewsig bitset and digest fields tags", () => {
  test("[VSIG-006] f bitset stays exact across bit positions 0, 31, 32, and 63 without 32-bit wraparound", () => {
    const selected = ["attr00", "attr31", "attr32", "attr63"];
    const tag = encodeFieldsTag(paths64, selected, true);
    expect(tag.charAt(0)).toBe("f");
    expect(decodeFieldsTag(paths64, tag)).toStrictEqual(selected);
    const reversed = encodeFieldsTag(paths64, ["attr63", "attr00", "attr32", "attr31"], true);
    expect(reversed).toBe(tag);
    const allTag = encodeFieldsTag(paths64, [...paths64].toReversed(), true);
    expect(decodeFieldsTag(paths64, allTag)).toStrictEqual(paths64);
    const onlyHigh = encodeFieldsTag(paths64, ["attr32", "attr63"], true);
    expect(decodeFieldsTag(paths64, onlyHigh)).toStrictEqual(["attr32", "attr63"]);
    expect(decodeFieldsTag(paths64, encodeFieldsTag(paths64, ["attr31"], true))).toStrictEqual(["attr31"]);
    expect(tag).not.toBe(onlyHigh);
    expect(allTag).not.toBe(tag);
  });

  test("[VSIG-007] open and >64-field schemas emit d digest tags discriminated statelessly by prefix", () => {
    const closed65Tag = encodeFieldsTag(paths65, ["attr00", "attr31", "attr63"], true);
    expect(closed65Tag.charAt(0)).toBe("d");
    expect(closed65Tag.length).toBe(5);
    const openTag = encodeFieldsTag(["a", "b", "c", "d", "e"], ["e", "a"], false);
    expect(openTag.charAt(0)).toBe("d");
    expect(openTag.length).toBe(5);
    const fTag = encodeFieldsTag(paths64, ["attr00", "attr01"], true);
    const fTok = parseToken(formatToken({ scope: null, state: "AAAAAAAAAAAAAAAAAAAAAA", cas: "v1", viewSig: { fieldsTag: fTag, hop: 0 } }));
    const dTok = parseToken(
      formatToken({ scope: null, state: "AAAAAAAAAAAAAAAAAAAAAA", cas: "v1", viewSig: { fieldsTag: closed65Tag, hop: 0 } }),
    );
    expect(fTok.viewSig?.fieldsTag?.startsWith("f")).toBe(true);
    expect(dTok.viewSig?.fieldsTag?.startsWith("d")).toBe(true);
    expect(decodeFieldsTag(paths65, closed65Tag)).toBeNull();
    expect(decodeFieldsTag(paths65, closed65Tag, createFieldsRegistry())).toBeNull();
    const registry = createFieldsRegistry();
    const digest4 = registry.register(["attr00", "attr31", "attr63"]);
    expect(`d${digest4}`).toBe(closed65Tag);
    expect(decodeFieldsTag(paths65, closed65Tag, registry)).toStrictEqual(["attr00", "attr31", "attr63"]);
  });

  test("[VSIG-007] digest resolution fails closed deterministically for unknown d entries", async () => {
    const registry = createFieldsRegistry();
    const digest4 = registry.register(["m1", "m2"]);
    const tag = `d${digest4}`;
    expect(decodeFieldsTag(["m1", "m2"], tag, registry)).toStrictEqual(["m1", "m2"]);
    const emptyRegistry = createFieldsRegistry();
    expect(decodeFieldsTag(["m1", "m2"], tag, emptyRegistry)).toBeNull();
    expect(decodeFieldsTag(["m1", "m2"], tag, () => null)).toBeNull();
  });
});
