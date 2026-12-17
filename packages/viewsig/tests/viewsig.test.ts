import { describe, expect, test } from "bun:test";
import { ViewSigError, compareUtf8, matchesDigestPrefix } from "@dyffr/contracts";
import { loadCoreVectors } from "../../../scripts/test-helpers";
import { assertDomainErrorCode, assertMetamorphic, assertProperty, assertRoundTrip } from "../../../scripts/test-invariants";
import {
  assertScopeCompatible,
  assertVisible,
  createFieldsRegistry,
  decodeFieldsTag,
  encodeFieldsTag,
  formatToken,
  formatViewSig,
  parseToken,
  parseViewSig,
  percentDecodeTokenPart,
  percentEncodeTokenPart,
} from "../src/index";

const openPolicy = {
  name: "O",
  keyField: "id",
  config: { key: "id" },
  knownPaths: [],
  fieldClasses: {},
  writableVolatile: [],
  keyedMaps: {},
  isClosedSchema: false,
  priorityRanks: [],
};

const paths64 = Array.from({ length: 64 }, (_, i) => `attr${String(i).padStart(2, "0")}`);
const paths65 = Array.from({ length: 65 }, (_, i) => `attr${String(i).padStart(2, "0")}`);

describe("@dyffr/viewsig", () => {
  test("[VSIG-001] core-v1 token, percent-escape, and bitset vectors with exact error codes", async () => {
    const vec = loadCoreVectors() as {
      readonly fieldsBitset: {
        readonly knownPaths: readonly string[];
        readonly cases: readonly { readonly selected: readonly string[]; readonly tag: string }[];
      };
      readonly tokens: {
        readonly valid: readonly { readonly raw: string; readonly parsed: unknown }[];
        readonly invalidCodes: readonly { readonly raw: string; readonly code: string }[];
      };
    };
    for (const c of vec.fieldsBitset.cases) {
      expect(encodeFieldsTag(vec.fieldsBitset.knownPaths, c.selected, true)).toBe(c.tag);
      expect(decodeFieldsTag(vec.fieldsBitset.knownPaths, c.tag)).toStrictEqual([...c.selected].toSorted());
    }
    for (const t of vec.tokens.valid) {
      const parsed = parseToken(t.raw);
      expect(parsed).toStrictEqual(t.parsed as ReturnType<typeof parseToken>);
      expect(formatToken(parsed)).toBe(t.raw);
    }
    for (const bad of vec.tokens.invalidCodes) {
      await assertDomainErrorCode(() => {
        parseToken(bad.raw);
      }, bad.code);
    }
    expect(() => parseToken("123456789012:v1")).toThrow(ViewSigError);
    expect(encodeFieldsTag(["ship.city", "status"], ["/ship/city"], true)).toBe("fAQ");
  });

  test("[VSIG-002] percent-encoding symmetry and property round-trip over shell-unsafe CAS/keys", async () => {
    expect(percentDecodeTokenPart("a%2Fb")).toBe("a/b");
    expect(percentEncodeTokenPart("a/b")).toBe("a%2Fb");
    expect(percentDecodeTokenPart("plain")).toBe("plain");
    expect(percentEncodeTokenPart("plain")).toBe("plain");
    expect(percentEncodeTokenPart("a\tb")).toBe("a%09b");
    expect(percentDecodeTokenPart("a%09b")).toBe("a\tb");

    const knownPaths = Array.from({ length: 12 }, (_, i) => `f${String(i).padStart(2, "0")}`);
    await assertProperty(
      "token-viewSig-roundtrip",
      202,
      30,
      (rng) => ({
        scope: rng.nextBool() ? rng.nextString("abcdefgh01234567", 8, 8) : null,
        state: rng.nextString("abcdefgh01234567", 8, 8),
        cas: rng.nextString("abc:/~,% 12", 1, 14),
        selected: rng.shuffle(knownPaths).slice(0, rng.nextInt(1, knownPaths.length + 1)),
        afterKey: rng.nextString("ord-:/~,% 1", 1, 10),
        cutKey: rng.nextString("ord-:/~,% 9", 1, 10),
        hop: rng.nextInt(0, 20),
      }),
      async (s) => {
        const tok = formatToken({
          scope: s.scope,
          state: s.state,
          cas: s.cas,
          viewSig: {
            fieldsTag: encodeFieldsTag(knownPaths, s.selected, true),
            afterKey: s.afterKey,
            cutKey: s.cutKey,
            hop: s.hop,
          },
        });
        expect(tok).not.toContain(" ");
        assertRoundTrip(formatToken, parseToken, parseToken(tok));
        await assertMetamorphic(
          { selected: s.selected },
          (base) => ({ selected: [...base.selected].toReversed() }),
          (tag: string) => tag,
          (input) => encodeFieldsTag(knownPaths, input.selected, true),
        );
      },
    );
  });

  test("[VSIG-003] rejects malformed tokens and ViewSig trailers without silent truncation", async () => {
    for (const raw of ["", "abc", "a/b/c:1", "scope/:1", "/state:1", "state:", "state:bad%ZZcas", "state:bad%2", "ab12/cd:cas"]) {
      await assertDomainErrorCode(() => {
        parseToken(raw);
      }, "INVALID_TOKEN");
    }
    for (const trailer of ["~", "~,cord-002", "~f4a8,d9b1", "~h-1", "~h1,h2", "~x99", "~f12~c3"]) {
      await assertDomainErrorCode(() => {
        parseToken(`k7m2p9x1/m3b8x2v9:v1${trailer}`);
      }, "INVALID_VIEWSIG");
    }
    for (const badSig of ["a%zz", "dabc", "f!!!", "z9"]) {
      await assertDomainErrorCode(() => {
        parseViewSig(badSig);
      }, "INVALID_VIEWSIG");
    }
    for (const badPart of ["x%zz", "%FF"]) {
      await assertDomainErrorCode(() => {
        percentDecodeTokenPart(badPart);
      }, "INVALID_TOKEN");
    }
  });

  test("[VSIG-004] parses and formats ViewSig losslessly, omitting empty tags and hop zero", () => {
    const sig = parseViewSig("fAQ,cord-001");
    expect(sig.fieldsTag).toBe("fAQ");
    expect(sig.cutKey).toBe("ord-001");
    expect(formatViewSig(sig)).toBe("fAQ,cord-001");
    expect(parseViewSig("fAQ,h2").hop).toBe(2);
    const tokSig = parseToken("k7m2p9x1/m3b8x2v9:v1~aord-001").viewSig;
    if (tokSig === null) throw new TypeError("expected viewSig");
    expect(formatViewSig(tokSig)).toBe("aord-001");
    expect(formatViewSig({ fieldsTag: undefined, afterKey: undefined, cutKey: undefined, hop: 0 })).toBe("");
    expect(formatViewSig({ fieldsTag: undefined, afterKey: undefined, cutKey: undefined, hop: 2 })).toBe("h2");
    expect(formatViewSig({ fieldsTag: "dab12", afterKey: undefined, cutKey: "ord-002", hop: 0 })).toBe("dab12,cord-002");
    expect(formatViewSig({ fieldsTag: undefined, afterKey: "ord-001", cutKey: "ord-004", hop: 3 })).toBe("aord-001,cord-004,h3");
    expect(formatViewSig({ fieldsTag: "fAQ", afterKey: "ord-001", cutKey: "ord-004", hop: 3 })).toBe("fAQ,aord-001,cord-004,h3");
  });

  test("[VSIG-005] matchesDigestPrefix enforces 8-char minimum and full digest equality", () => {
    expect(matchesDigestPrefix("k7m2p9x1", "k7m2p9x1ABCDEF12345678")).toBe(true);
    expect(matchesDigestPrefix("k7m2p9x1ABCDEF12345678", "k7m2p9x1")).toBe(true);
    expect(matchesDigestPrefix("k7m2p9x1ABCDEF12345678", "k7m2p9x1ABCDEF12345678")).toBe(true);
    expect(matchesDigestPrefix("k7m2p9x1ABCDEF12345678", "k7m2p9x1ZZZZZZ98765432")).toBe(false);
    expect(matchesDigestPrefix("k7m2p9x1ABCDEF12345678", "n8c4q2z0ABCDEF12345678")).toBe(false);
    expect(matchesDigestPrefix("k7m2p9x1ABCDEF12345678", "k7m2p9x1ABCDEF99999999")).toBe(false);
    expect(matchesDigestPrefix("k7m2p9x", "k7m2p9x1ABCDEF12345678")).toBe(false);
    expect(matchesDigestPrefix("k7m2p9x1ABCDEF12345678", "k7m2p9x")).toBe(false);
    expect(matchesDigestPrefix("", "k7m2p9x1ABCDEF12345678")).toBe(false);
    expect(matchesDigestPrefix("k7m2p9x1", "")).toBe(false);
    expect(matchesDigestPrefix("k7", "k7")).toBe(true);
    expect(matchesDigestPrefix("k7m2p9x1", "k7m2p9x")).toBe(false);
  });

  test("[VSIG-006] f bitset stays exact across bits 0, 31, 32, and 63 without 32-bit wraparound", () => {
    const selected = ["attr00", "attr31", "attr32", "attr63"];
    const tag = encodeFieldsTag(paths64, selected, true);
    expect(tag.charAt(0)).toBe("f");
    expect(decodeFieldsTag(paths64, tag)).toStrictEqual(selected);
    expect(encodeFieldsTag(paths64, ["attr63", "attr00", "attr32", "attr31"], true)).toBe(tag);
    const allTag = encodeFieldsTag(paths64, [...paths64].toReversed(), true);
    expect(decodeFieldsTag(paths64, allTag)).toStrictEqual(paths64);
    const onlyHigh = encodeFieldsTag(paths64, ["attr32", "attr63"], true);
    expect(decodeFieldsTag(paths64, onlyHigh)).toStrictEqual(["attr32", "attr63"]);
    expect(decodeFieldsTag(paths64, encodeFieldsTag(paths64, ["attr31"], true))).toStrictEqual(["attr31"]);
    expect(tag).not.toBe(onlyHigh);
    expect(allTag).not.toBe(tag);
  });

  test("[VSIG-007] open and >64-field schemas emit d digest tags and fail closed on unknown entries", () => {
    const closed65Tag = encodeFieldsTag(paths65, ["attr00", "attr31", "attr63"], true);
    expect(closed65Tag.charAt(0)).toBe("d");
    expect(closed65Tag.length).toBe(5);
    expect(encodeFieldsTag(["a", "b", "c", "d", "e"], ["e", "a"], false).length).toBe(5);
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
    expect(`d${registry.register(["attr00", "attr31", "attr63"])}`).toBe(closed65Tag);
    expect(decodeFieldsTag(paths65, closed65Tag, registry)).toStrictEqual(["attr00", "attr31", "attr63"]);
    expect(decodeFieldsTag(["m1", "m2"], `d${registry.register(["m1", "m2"])}`, createFieldsRegistry())).toBeNull();
    expect(decodeFieldsTag(["m1", "m2"], `d${registry.register(["m1", "m2"])}`, () => null)).toBeNull();
  });

  test("[VSIG-008] [VSIG-009] enforces scope compatibility and field-mask visibility", async () => {
    const meta = { scope: "vipscope", command: "orders", canonical_filters: { tier: "vip" }, authz_identity: "staff", schema_hash: "sh" };
    for (const opts of [
      { resolveScopeMeta: undefined, expectedWriteScopeFilters: {} },
      { resolveScopeMeta: async () => null, expectedWriteScopeFilters: {} },
      { resolveScopeMeta: async () => meta, expectedWriteScopeFilters: {}, expectedAuthzIdentity: "someone-else" },
      { resolveScopeMeta: async () => meta, expectedWriteScopeFilters: {}, expectedSchemaHash: "other-hash" },
      { resolveScopeMeta: async () => meta, expectedWriteScopeFilters: { tier: "std" } },
    ]) {
      await assertDomainErrorCode(
        () => assertScopeCompatible({ tokenScope: "vipscope", defaultReadScope: "defaultscope", ...opts }),
        "SCOPE_MISMATCH",
      );
    }
    await expect(
      assertScopeCompatible({
        tokenScope: "vipscope",
        defaultReadScope: "defaultscope",
        expectedWriteScopeFilters: { status: "packed" },
        resolveScopeMeta: () => ({ ...meta, canonical_filters: { status: "packed" } }),
      }),
    ).resolves.toBeUndefined();

    const knownPaths = ["id", "status", "ship.city"];
    const schemaPolicy = { ...openPolicy, knownPaths };
    const registry = createFieldsRegistry();
    registry.register(knownPaths);
    const fieldsTag = encodeFieldsTag(knownPaths, ["/status"], true);
    const sig = parseToken(`k7m2p9x1/m3b8x2v9:v1~${fieldsTag}`).viewSig;
    await assertDomainErrorCode(
      () => assertVisible(schemaPolicy, sig, { targetKey: "ord-001", requiredFields: ["ship.city"], fieldsRegistry: registry }),
      "FIELD_MASKED",
    );
    expect(
      assertVisible(schemaPolicy, sig, { targetKey: "ord-001", requiredFields: ["status"], fieldsRegistry: registry }),
    ).toBeUndefined();
    expect(assertVisible(schemaPolicy, null, { targetKey: "ord-001", requiredFields: ["ship.city"] })).toBeUndefined();
    await assertDomainErrorCode(
      () => assertVisible(schemaPolicy, parseViewSig("dzzzz"), { targetKey: "ord-001", requiredFields: [], fieldsRegistry: () => null }),
      "UNKNOWN_FIELDS_DIGEST",
    );
    expect(decodeFieldsTag(knownPaths, fieldsTag, registry)).toStrictEqual(["status"]);
  });

  test("[VSIG-010] custom hasher registry, UTF-8 bounds, and priority rank compareKeys", async () => {
    const reg = createFieldsRegistry();
    const customHasher = (d: Uint8Array): Uint8Array => new Uint8Array(16).fill((d[0] ?? 1) + 7);
    const tag = encodeFieldsTag([], ["b", "a"], false, customHasher);
    reg.register(["a", "b"], customHasher);
    expect(decodeFieldsTag([], tag, reg)).toStrictEqual(["a", "b"]);

    const sig = parseToken("k7m2p9x1/m3b8x2v9:v1~aord-001,cord-003").viewSig;
    await assertDomainErrorCode(() => assertVisible(openPolicy, sig, { targetKey: "ord-004" }), "HIDDEN_TARGET");
    await assertDomainErrorCode(() => assertVisible(openPolicy, sig, { targetKey: "ord-001" }), "HIDDEN_TARGET");
    const rankByKey = new Map<string, number>([
      ["ord-001", 0],
      ["ord-004", 0],
      ["ord-002", 1],
      ["ord-003", 1],
    ]);
    const compareByPriority = (a: string, b: string): number => {
      const rankA = rankByKey.get(a) ?? 0;
      const rankB = rankByKey.get(b) ?? 0;
      return rankA !== rankB ? rankA - rankB : compareUtf8(a, b);
    };
    const pSig = parseViewSig("aord-001,cord-002");
    expect(assertVisible(openPolicy, pSig, { targetKey: "ord-004", compareKeys: compareByPriority })).toBeUndefined();
    expect(assertVisible(openPolicy, pSig, { targetKey: "ord-002", compareKeys: compareByPriority })).toBeUndefined();
    await assertDomainErrorCode(
      () => assertVisible(openPolicy, pSig, { targetKey: "ord-001", compareKeys: compareByPriority }),
      "HIDDEN_TARGET",
    );
    await assertDomainErrorCode(
      () => assertVisible(openPolicy, pSig, { targetKey: "ord-003", compareKeys: compareByPriority }),
      "HIDDEN_TARGET",
    );
  });
});
