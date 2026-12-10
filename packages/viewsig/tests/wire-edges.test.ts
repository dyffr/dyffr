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
  test("percent-encodes token parts symmetrically", () => {
    expect(percentDecodeTokenPart("a%2Fb")).toBe("a/b");
    expect(percentEncodeTokenPart("a/b")).toBe("a%2Fb");
    expect(percentDecodeTokenPart("plain")).toBe("plain");
    expect(percentEncodeTokenPart("plain")).toBe("plain");
  });

  test("parses and formats view signatures losslessly", () => {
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

  test("rejects scope mismatches with precise codes", async () => {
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

  test("masks required fields hidden by the view signature", async () => {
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

  test("rejects malformed ViewSig tags and token prefixes with precise codes", async () => {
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
      parseToken("ab12/cd:cas");
    }, "INVALID_TOKEN");
    await assertDomainErrorCode(() => {
      percentDecodeTokenPart("x%zz");
    }, "INVALID_TOKEN");
    await assertDomainErrorCode(() => {
      percentDecodeTokenPart("%FF");
    }, "INVALID_TOKEN");
    await assertDomainErrorCode(() => {
      parseToken("a:b~f12~c3");
    }, "INVALID_VIEWSIG");
    expect(percentEncodeTokenPart("a\tb")).toBe("a%09b");
    expect(percentDecodeTokenPart("a%09b")).toBe("a\tb");
  });
});
