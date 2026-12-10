import { describe, expect, test } from "bun:test";
import { assertDomainErrorCode } from "../../../scripts/test-invariants";
import {
  assertScopeCompatible,
  assertVisible,
  createFieldsRegistry,
  decodeFieldsTag,
  encodeFieldsTag,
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

describe("@dyffr/viewsig wire and scope edges", () => {
  test("[VSIG-002] percent-encodes token parts symmetrically", () => {
    expect(percentDecodeTokenPart("a%2Fb")).toBe("a/b");
    expect(percentEncodeTokenPart("a/b")).toBe("a%2Fb");
    expect(percentDecodeTokenPart("plain")).toBe("plain");
    expect(percentEncodeTokenPart("plain")).toBe("plain");
  });

  test("[VSIG-004] parses and formats view signatures losslessly", () => {
    const sig = parseViewSig("fAQ,cord-001");
    expect(sig.fieldsTag).toBe("fAQ");
    expect(sig.cutKey).toBe("ord-001");
    expect(formatViewSig(sig)).toBe("fAQ,cord-001");
    const hopSig = parseViewSig("fAQ,h2");
    expect(hopSig.hop).toBe(2);
    const tok = parseToken("k7m2p9x1/m3b8x2v9:v1~aord-001");
    const tokSig = tok.viewSig;
    if (tokSig === null) throw new TypeError("expected viewSig");
    expect(formatViewSig(tokSig)).toBe("aord-001");
  });

  test("[VSIG-004] formatViewSig omits empty tags, leading commas, and hop zero", () => {
    expect(formatViewSig({ fieldsTag: undefined, afterKey: undefined, cutKey: undefined, hop: 0 })).toBe("");
    expect(formatViewSig({ fieldsTag: undefined, afterKey: undefined, cutKey: undefined, hop: 2 })).toBe("h2");
    expect(formatViewSig({ fieldsTag: "dab12", afterKey: undefined, cutKey: "ord-002", hop: 0 })).toBe("dab12,cord-002");
    expect(formatViewSig({ fieldsTag: undefined, afterKey: "ord-001", cutKey: "ord-004", hop: 3 })).toBe("aord-001,cord-004,h3");
    const formatted = formatViewSig({ fieldsTag: "fAQ", afterKey: "ord-001", cutKey: "ord-004", hop: 3 });
    expect(formatted).toBe("fAQ,aord-001,cord-004,h3");
    expect(formatted.indexOf("f")).toBeLessThan(formatted.indexOf("a"));
    expect(formatted.indexOf("a")).toBeLessThan(formatted.indexOf("c"));
    expect(formatted.indexOf("c")).toBeLessThan(formatted.indexOf("h"));
  });

  test("[VSIG-008] rejects scope mismatches with precise codes", async () => {
    const meta = { scope: "vipscope", command: "orders", canonical_filters: { tier: "vip" }, authz_identity: "staff", schema_hash: "sh" };
    await assertDomainErrorCode(
      () =>
        assertScopeCompatible({
          tokenScope: "vipscope",
          defaultReadScope: "defaultscope",
          expectedWriteScopeFilters: {},
          resolveScopeMeta: undefined,
        }),
      "SCOPE_MISMATCH",
    );
    await assertDomainErrorCode(
      () =>
        assertScopeCompatible({
          tokenScope: "vipscope",
          defaultReadScope: "defaultscope",
          expectedWriteScopeFilters: {},
          resolveScopeMeta: async () => null,
        }),
      "SCOPE_MISMATCH",
    );
    await assertDomainErrorCode(
      () =>
        assertScopeCompatible({
          tokenScope: "vipscope",
          defaultReadScope: "defaultscope",
          expectedWriteScopeFilters: {},
          resolveScopeMeta: async () => meta,
          expectedAuthzIdentity: "someone-else",
        }),
      "SCOPE_MISMATCH",
    );
    await assertDomainErrorCode(
      () =>
        assertScopeCompatible({
          tokenScope: "vipscope",
          defaultReadScope: "defaultscope",
          expectedWriteScopeFilters: {},
          resolveScopeMeta: async () => meta,
          expectedSchemaHash: "other-hash",
        }),
      "SCOPE_MISMATCH",
    );
    await assertDomainErrorCode(
      () =>
        assertScopeCompatible({
          tokenScope: "vipscope",
          defaultReadScope: "defaultscope",
          expectedWriteScopeFilters: { tier: "std" },
          resolveScopeMeta: async () => meta,
        }),
      "SCOPE_MISMATCH",
    );
  });

  test("[VSIG-009] masks required fields hidden by the view signature", async () => {
    const knownPaths = ["id", "status", "ship.city"];
    const schemaPolicy = { ...openPolicy, knownPaths };
    const registry = createFieldsRegistry();
    registry.register(knownPaths);
    const fieldsTag = encodeFieldsTag(knownPaths, ["/status"], true);
    const sig = parseToken(`k7m2p9x1/m3b8x2v9:v1~${fieldsTag}`).viewSig;
    if (sig === null) throw new TypeError("expected viewSig");
    await assertDomainErrorCode(
      () =>
        assertVisible(schemaPolicy, sig, {
          targetKey: "ord-001",
          requiredFields: ["ship.city"],
          fieldsRegistry: registry,
        }),
      "FIELD_MASKED",
    );
    expect(
      assertVisible(schemaPolicy, sig, { targetKey: "ord-001", requiredFields: ["status"], fieldsRegistry: registry }),
    ).toBeUndefined();
    expect(assertVisible(schemaPolicy, null, { targetKey: "ord-001", requiredFields: ["ship.city"] })).toBeUndefined();
    const digestSig = parseViewSig("dzzzz");
    await assertDomainErrorCode(
      () =>
        assertVisible(schemaPolicy, digestSig, {
          targetKey: "ord-001",
          requiredFields: [],
          fieldsRegistry: () => null,
        }),
      "UNKNOWN_FIELDS_DIGEST",
    );
    expect(decodeFieldsTag(knownPaths, fieldsTag, registry)).toStrictEqual(["status"]);
  });

  test("[VSIG-003] rejects malformed tokens and token prefixes with precise codes", async () => {
    const invalidTokens = ["", "abc", "a/b/c:1", "scope/:1", "/state:1", "state:", "state:bad%ZZcas", "state:bad%2"];
    for (const raw of invalidTokens) {
      await assertDomainErrorCode(() => {
        parseToken(raw);
      }, "INVALID_TOKEN");
    }
    await assertDomainErrorCode(() => {
      parseToken("ab12/cd:cas");
    }, "INVALID_TOKEN");
  });

  test("[VSIG-003] rejects illegal ViewSig trailers without silent truncation", async () => {
    const prefix = "k7m2p9x1/m3b8x2v9:v1";
    const invalidTrailers = ["~", "~,cord-002", "~f4a8,d9b1", "~h-1", "~h1,h2", "~x99", "~f12~c3"];
    for (const trailer of invalidTrailers) {
      await assertDomainErrorCode(() => {
        parseToken(`${prefix}${trailer}`);
      }, "INVALID_VIEWSIG");
    }
    await assertDomainErrorCode(() => {
      parseViewSig("a%zz");
    }, "INVALID_VIEWSIG");
    await assertDomainErrorCode(() => {
      parseViewSig("dabc");
    }, "INVALID_VIEWSIG");
    await assertDomainErrorCode(() => {
      parseViewSig("f!!!");
    }, "INVALID_VIEWSIG");
    await assertDomainErrorCode(() => {
      parseViewSig("z9");
    }, "INVALID_VIEWSIG");
    await assertDomainErrorCode(() => {
      percentDecodeTokenPart("x%zz");
    }, "INVALID_TOKEN");
    await assertDomainErrorCode(() => {
      percentDecodeTokenPart("%FF");
    }, "INVALID_TOKEN");
    expect(percentEncodeTokenPart("a\tb")).toBe("a%09b");
    expect(percentDecodeTokenPart("a%09b")).toBe("a\tb");
  });
});
