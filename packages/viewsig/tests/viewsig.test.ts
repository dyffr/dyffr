import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ViewSigError, compareUtf8 } from "@dyffr/contracts";
import { assertDomainErrorCode, assertMetamorphic, assertProperty, assertRoundTrip } from "../../../scripts/test-invariants";
import {
  assertScopeCompatible,
  assertVisible,
  createFieldsRegistry,
  decodeFieldsTag,
  encodeFieldsTag,
  formatToken,
  parseToken,
  parseViewSig,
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

describe("@dyffr/viewsig", () => {
  test("[VSIG-001] core-v1 token, percent-escape, and bitset vectors with exact error codes", async () => {
    const vec = JSON.parse(readFileSync(resolve(process.cwd(), "spec/v1/vectors/core-v1.json"), "utf8")) as {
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

  test("[VSIG-002] property round-trips shell-unsafe CAS/keys and order-invariant fieldsBitset", async () => {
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

  test("[VSIG-010] custom hasher registry, UTF-8 visibility bounds, and ReadScope ⊇ WriteScope containment", async () => {
    const reg = createFieldsRegistry();
    const customHasher = (d: Uint8Array): Uint8Array => new Uint8Array(16).fill((d[0] ?? 1) + 7);
    const tag = encodeFieldsTag([], ["b", "a"], false, customHasher);
    reg.register(["a", "b"], customHasher);
    expect(decodeFieldsTag([], tag, reg)).toStrictEqual(["a", "b"]);

    const sig = parseToken("k7m2p9x1/m3b8x2v9:v1~aord-001,cord-003").viewSig;
    await assertDomainErrorCode(() => assertVisible(openPolicy, sig, { targetKey: "ord-004" }), "HIDDEN_TARGET");
    await assertDomainErrorCode(() => assertVisible(openPolicy, sig, { targetKey: "ord-001" }), "HIDDEN_TARGET");
    await assertDomainErrorCode(
      () =>
        assertScopeCompatible({
          tokenScope: "vipscope",
          defaultReadScope: "defaultscope",
          expectedWriteScopeFilters: { status: "packed" },
          resolveScopeMeta: () => ({
            scope: "vipscope",
            command: "orders",
            canonical_filters: { tier: "vip" },
            authz_identity: "a",
            schema_hash: "s",
          }),
        }),
      "SCOPE_MISMATCH",
    );
    await expect(
      assertScopeCompatible({
        tokenScope: "vipscope",
        defaultReadScope: "defaultscope",
        expectedWriteScopeFilters: { status: "packed" },
        resolveScopeMeta: () => ({
          scope: "vipscope",
          command: "orders",
          canonical_filters: { status: "packed" },
          authz_identity: "a",
          schema_hash: "s",
        }),
      }),
    ).resolves.toBeUndefined();
  });

  test("[VSIG-010] priority rank compareKeys overrides lexical key order in half-open window bounds", async () => {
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
    const sig = parseViewSig("aord-001,cord-002");
    expect(assertVisible(openPolicy, sig, { targetKey: "ord-004", compareKeys: compareByPriority })).toBeUndefined();
    expect(assertVisible(openPolicy, sig, { targetKey: "ord-002", compareKeys: compareByPriority })).toBeUndefined();
    await assertDomainErrorCode(
      () => assertVisible(openPolicy, sig, { targetKey: "ord-001", compareKeys: compareByPriority }),
      "HIDDEN_TARGET",
    );
    await assertDomainErrorCode(
      () => assertVisible(openPolicy, sig, { targetKey: "ord-003", compareKeys: compareByPriority }),
      "HIDDEN_TARGET",
    );
  });
});
