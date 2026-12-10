import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ViewSigError } from "@dyffr/contracts";
import {
  assertScopeCompatible,
  assertVisible,
  createFieldsRegistry,
  decodeFieldsTag,
  encodeFieldsTag,
  formatToken,
  parseToken,
} from "../src/index";

describe("@dyffr/viewsig", () => {
  test("core-v1 token, percent-escape, and bitset vectors", () => {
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
      expect(() => parseToken(bad.raw)).toThrow(ViewSigError);
    }
    expect(() => parseToken("123456789012:v1")).toThrow(ViewSigError);
    expect(encodeFieldsTag(["ship.city", "status"], ["/ship/city"], true)).toBe("fAQ");
  });

  test("custom hasher registry, UTF-8 visibility bounds, and ReadScope ⊇ WriteScope containment", async () => {
    const reg = createFieldsRegistry();
    const customHasher = (d: Uint8Array): Uint8Array => new Uint8Array(16).fill((d[0] ?? 1) + 7);
    const tag = encodeFieldsTag([], ["b", "a"], false, customHasher);
    reg.register(["a", "b"], customHasher);
    expect(decodeFieldsTag([], tag, reg)).toStrictEqual(["a", "b"]);

    const sig = parseToken("k7m2p9x1/m3b8x2v9:v1~aord-001,cord-003").viewSig;
    expect(() =>
      assertVisible(
        {
          name: "O",
          keyField: "id",
          config: { key: "id" },
          knownPaths: [],
          fieldClasses: {},
          writableVolatile: [],
          keyedMaps: {},
          isClosedSchema: false,
          priorityRanks: [],
        },
        sig,
        { targetKey: "ord-004" },
      ),
    ).toThrow(ViewSigError);

    await expect(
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
    ).rejects.toThrow(ViewSigError);

    await expect(
      assertScopeCompatible({
        tokenScope: "allscope",
        defaultReadScope: "defaultscope",
        expectedWriteScopeFilters: { status: "packed" },
        resolveScopeMeta: () => ({ scope: "allscope", command: "orders", canonical_filters: {}, authz_identity: "a", schema_hash: "s" }),
      }),
    ).resolves.toBeUndefined();
  });
});
