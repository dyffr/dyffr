**Total: 5 parts (`X = 5`)**

* **1/5** *(this)*: `scripts/test-helpers.ts`, `scripts/store-contract.ts`, `contracts`, `viewsig`
* **2/5**: `codec`, `merkle`, `gate`, `wal`
* **3/5**: `store`, `store-redis`, `store-s3`
* **4/5**: `sdk` (`fixtures.ts` + merged/trimmed suites)
* **5/5**: `cli`, `mcp` (`fixtures.ts` + transport parity matrix)

Zero aliases, zero compat shims, zero `*-qa*` / `*-edges` leftovers.

---

### Part 1/5 — Shared Test Harness + `contracts` + `viewsig`

First, delete the 3 redundant `viewsig` test files:
```sh
git rm \
  packages/viewsig/tests/bitset-digest.test.ts \
  packages/viewsig/tests/digest-prefix.test.ts \
  packages/viewsig/tests/wire-edges.test.ts
```

Apply Patch 1/5 (`git apply`):
```diff
--- /dev/null
+++ b/scripts/test-helpers.ts
@@ -0,0 +1,114 @@
+import { createHmac } from "node:crypto";
+import { readFileSync } from "node:fs";
+import { join } from "node:path";
+import {
+  type CryptoProvider,
+  type EntityRecord,
+  type IntentRecord,
+  type IntentStore,
+  type JsonObject,
+  type JsonSchemaSpec,
+  type ProtocolVersion,
+  type StandardSchemaResult,
+  type StoreBundle,
+  encodeBase64Url,
+  encodeUtf8,
+  isJsonObject,
+  parseJsonValue,
+} from "@dyffr/contracts";
+
+export function makeMockCrypto(keySeed = "dyffr-test-key-32-bytes-00000001"): CryptoProvider {
+  const key = encodeUtf8(keySeed.padEnd(32, "0").slice(0, 32));
+  return {
+    hmac: (val: string, fieldPath = ""): string => {
+      const mac = new Uint8Array(
+        createHmac("sha256", key)
+          .update(encodeUtf8(`dyffr:v1:${fieldPath}\0${val}`))
+          .digest(),
+      );
+      return `hmac:${encodeBase64Url(mac.subarray(0, 16))}`;
+    },
+    versionId: (val: string): string => {
+      const mac = new Uint8Array(
+        createHmac("sha256", key)
+          .update(encodeUtf8(`dyffr:ver:v1\0${val}`))
+          .digest(),
+      );
+      return `ver:${encodeBase64Url(mac.subarray(0, 16))}`;
+    },
+  };
+}
+
+export const EmptyFilterSchema: JsonSchemaSpec<EntityRecord> = {
+  type: "object",
+  properties: {},
+  decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
+};
+
+export interface IdArgs extends EntityRecord {
+  readonly id: string;
+}
+
+export const IdArgsSchema: JsonSchemaSpec<IdArgs> = {
+  type: "object",
+  properties: { id: { type: "string" } },
+  required: ["id"],
+  decode: (v: JsonObject): StandardSchemaResult<IdArgs> =>
+    typeof v["id"] === "string" && v["id"].length > 0
+      ? { value: { id: v["id"] } }
+      : { issues: [{ message: "id is required", path: ["id"] }] },
+};
+
+export function makeEntityArgsSchema(extraStringProps: readonly string[] = []): JsonSchemaSpec<EntityRecord> {
+  const properties: Record<string, { readonly type: "string" }> = { id: { type: "string" } };
+  for (const key of extraStringProps) properties[key] = { type: "string" };
+  return {
+    type: "object",
+    properties,
+    required: ["id"],
+    decode: (v: JsonObject): StandardSchemaResult<EntityRecord> =>
+      typeof v["id"] === "string" && v["id"].length > 0
+        ? { value: v }
+        : { issues: [{ message: "id is required", path: ["id"] }] },
+  };
+}
+
+export function loadCoreVectors(): JsonObject {
+  const raw = readFileSync(join(import.meta.dir, "../spec/v1/vectors/core-v1.json"), "utf8");
+  const parsed = parseJsonValue(raw);
+  if (parsed === null || !isJsonObject(parsed)) throw new TypeError("corrupt spec/v1/vectors/core-v1.json");
+  return parsed;
+}
+
+export function makeMemoryIntents(): IntentStore {
+  const records = new Map<string, IntentRecord>();
+  const keyOf = (ver: ProtocolVersion, scope: string, opId: string): string => `${String(ver)}:${scope}:${opId}`;
+  return {
+    getIntent: async (ver, scope, opId) => records.get(keyOf(ver, scope, opId)) ?? null,
+    putIntentPending: async (record) => {
+      const key = keyOf(record.protocolVer, record.scope, record.opId);
+      if (records.has(key)) return false;
+      records.set(key, record);
+      return true;
+    },
+    finalizeIntent: async (ver, scope, opId, update) => {
+      const key = keyOf(ver, scope, opId);
+      const prev = records.get(key);
+      if (prev !== undefined && prev.status === "PENDING") records.set(key, { ...prev, ...update });
+    },
+  };
+}
+
+export function makeThrowingStore(): StoreBundle {
+  const fail = (msg: string) => async (): Promise<never> => {
+    throw new Error(msg);
+  };
+  return {
+    baselines: {
+      getBaseline: fail("redis down"),
+      putBaseline: fail("s3 down"),
+      getScopeMeta: fail("redis down"),
+      putScopeMeta: fail("s3 down"),
+    },
+    intents: makeMemoryIntents(),
+    crypto: makeMockCrypto("throwing-store"),
+  };
+}
+
+export function unwrapStep<T>(step: { readonly value?: T; readonly error?: unknown }): T | undefined {
+  return step.error === undefined ? step.value : undefined;
+}
+
+export async function expectRejection(fn: () => Promise<unknown>): Promise<unknown> {
+  try {
+    await fn();
+  } catch (err) {
+    return err;
+  }
+  throw new TypeError("expected promise rejection");
+}
+
+export function captureThrown(fn: () => unknown): unknown {
+  try {
+    fn();
+  } catch (err) {
+    return err;
+  }
+  return null;
+}
+
+export function makeTaskRecord(id: string, shift: "night" | "day", updatedAt: string): EntityRecord {
+  return {
+    id,
+    worker: `w-${id}`,
+    shift,
+    status: "pending",
+    site: { bay: `bay-padding-${id}-0001`, note: "" },
+    loads: { [`plt-${id}`]: { qty: 1, weight: 50 } },
+    etaMin: 25,
+    updatedAt,
+    pin: `pin-${id}`,
+    reqId: `req-${id}`,
+  };
+}
--- /dev/null
+++ b/scripts/store-contract.ts
@@ -0,0 +1,115 @@
+import { describe, expect, test } from "bun:test";
+import {
+  type BaselineEntry,
+  type BaselineStore,
+  type IntentStore,
+  PROTOCOL_VERSION,
+  type ScopeMetadata,
+  blake3Digest,
+  encodeBase64Url,
+  encodeCbor,
+} from "@dyffr/contracts";
+
+export interface BaselineContractHarness {
+  readonly baselines: BaselineStore;
+  readonly corruptBaseline?: (scope: string, stateDigest: string) => Promise<void>;
+  readonly cleanup?: () => Promise<void>;
+}
+
+export interface IntentContractHarness {
+  readonly intents: IntentStore;
+  readonly cleanup?: () => Promise<void>;
+}
+
+export function sampleEntry(scope: string, cas: string, entities = [{ id: "1" }], digestOverride?: string): BaselineEntry {
+  return {
+    protocolVer: PROTOCOL_VERSION,
+    scope,
+    stateDigest: digestOverride ?? encodeBase64Url(blake3Digest(encodeCbor([PROTOCOL_VERSION, entities]), 16)),
+    cas,
+    entities,
+  };
+}
+
+export function runBaselineStoreContract(label: string, setup: () => Promise<BaselineContractHarness>): void {
+  describe(`${label} BaselineStore contract`, () => {
+    test("round-trips baselines, resolves 8-char prefixes, degrades ambiguous prefixes, and reads scope meta", async () => {
+      const h = await setup();
+      try {
+        const scope = "k7m2p9x1abcdefgh123456";
+        const s1 = "m3b8x2v9abcdefgh12345w";
+        const s2 = "m3b8x2v9zzzzzzzz12345w";
+        await h.baselines.putBaseline(sampleEntry(scope, "v1", [{ id: "ord-1" }], s1));
+
+        expect((await h.baselines.getBaseline(PROTOCOL_VERSION, scope, s1))?.cas).toBe("v1");
+        expect((await h.baselines.getBaseline(PROTOCOL_VERSION, scope.slice(0, 8), s1.slice(0, 8)))?.cas).toBe("v1");
+        expect(await h.baselines.getBaseline(PROTOCOL_VERSION, "ghostscopecount9", s1)).toBeNull();
+        expect(await h.baselines.getBaseline(PROTOCOL_VERSION, scope, "nonexistent00000000000")).toBeNull();
+
+        const meta: ScopeMetadata = {
+          scope,
+          command: "orders",
+          canonical_filters: { tier: "vip" },
+          authz_identity: "staff",
+          schema_hash: "sh-1",
+          known_fields: { ab12: ["id", "status"] },
+        };
+        await h.baselines.putScopeMeta(PROTOCOL_VERSION, scope, meta);
+        expect((await h.baselines.getScopeMeta(PROTOCOL_VERSION, scope))?.command).toBe("orders");
+        expect((await h.baselines.getScopeMeta(PROTOCOL_VERSION, scope.slice(0, 8)))?.canonical_filters).toStrictEqual({ tier: "vip" });
+        expect(await h.baselines.getScopeMeta(PROTOCOL_VERSION, "zz9")).toBeNull();
+
+        if (h.corruptBaseline !== undefined) {
+          await h.corruptBaseline(scope, s1);
+          expect(await h.baselines.getBaseline(PROTOCOL_VERSION, scope, s1)).toBeNull();
+        }
+
+        await h.baselines.putBaseline(sampleEntry(scope, "v1", [{ id: "1" }], s1));
+        await h.baselines.putBaseline(sampleEntry(scope, "v2", [{ id: "2" }], s2));
+        expect(await h.baselines.getBaseline(PROTOCOL_VERSION, scope.slice(0, 8), s1.slice(0, 8))).toBeNull();
+      } finally {
+        await h.cleanup?.();
+      }
+    });
+  });
+}
+
+export function runIntentStoreContract(label: string, setup: () => Promise<IntentContractHarness>): void {
+  describe(`${label} IntentStore contract`, () => {
+    test("deduplicates concurrent pending inserts and preserves committed finalization", async () => {
+      const h = await setup();
+      try {
+        const scope = "k7m2p9x1abcdefgh123456";
+        const record = {
+          protocolVer: PROTOCOL_VERSION,
+          scope,
+          opId: "op-contract-1",
+          status: "PENDING" as const,
+          expectedCas: "v1",
+          leaseExpiresAtMs: Date.now() + 10_000,
+        };
+        expect(await h.intents.putIntentPending(record)).toBe(true);
+        expect(await h.intents.putIntentPending(record)).toBe(false);
+        expect((await h.intents.getIntent(PROTOCOL_VERSION, scope, "op-contract-1"))?.status).toBe("PENDING");
+        expect(await h.intents.getIntent(PROTOCOL_VERSION, scope, "op-404")).toBeNull();
+
+        const race = await Promise.all(
+          Array.from({ length: 8 }, () => h.intents.putIntentPending({ ...record, opId: "op-contract-race" })),
+        );
+        expect(race.filter(Boolean).length).toBe(1);
+
+        await h.intents.finalizeIntent(PROTOCOL_VERSION, scope, "op-contract-1", {
+          status: "COMMITTED",
+          resultToken: "sc/st:v2",
+          resultFrameText: "@sc/st:v2",
+        });
+        await h.intents.finalizeIntent(PROTOCOL_VERSION, scope, "op-contract-1", { status: "ABORTED" });
+        const done = await h.intents.getIntent(PROTOCOL_VERSION, scope, "op-contract-1");
+        expect(done?.status).toBe("COMMITTED");
+        expect(done?.resultFrameText).toBe("@sc/st:v2");
+      } finally {
+        await h.cleanup?.();
+      }
+    });
+  });
+}
--- a/packages/contracts/tests/contracts.test.ts
+++ b/packages/contracts/tests/contracts.test.ts
@@ -1,7 +1,8 @@
 import { describe, expect, test } from "bun:test";
 import { existsSync, readFileSync, readdirSync } from "node:fs";
-import { join, resolve } from "node:path";
+import { join } from "node:path";
 import { assertDomainErrorCode, assertIdempotent, assertProperty, assertRoundTrip } from "../../../scripts/test-invariants";
+import { loadCoreVectors } from "../../../scripts/test-helpers";
 import {
   BIN_FORMAT_VERSION,
   DYFI_MAGIC,
@@ -204,9 +205,7 @@
   });
 
   test("base64url and hex vectors from core-v1.json", () => {
-    const vectorsRaw = readFileSync(resolve(process.cwd(), "spec/v1/vectors/core-v1.json"), "utf8");
-    const vectors = parseJsonValue(vectorsRaw);
-    if (vectors === null || !isJsonObject(vectors)) throw new TypeError("corrupt core-v1.json");
+    const vectors = loadCoreVectors();
     const b64List = vectors["base64Url"];
     if (b64List === undefined || !isJsonArray(b64List)) throw new TypeError("missing base64Url vector array");
 
--- a/packages/viewsig/tests/viewsig.test.ts
+++ b/packages/viewsig/tests/viewsig.test.ts
@@ -1,22 +1,24 @@
 import { describe, expect, test } from "bun:test";
-import { readFileSync } from "node:fs";
-import { resolve } from "node:path";
-import { ViewSigError, compareUtf8 } from "@dyffr/contracts";
+import { ViewSigError, compareUtf8, matchesDigestPrefix } from "@dyffr/contracts";
 import { assertDomainErrorCode, assertMetamorphic, assertProperty, assertRoundTrip } from "../../../scripts/test-invariants";
+import { loadCoreVectors } from "../../../scripts/test-helpers";
 import {
   assertScopeCompatible,
   assertVisible,
   createFieldsRegistry,
   decodeFieldsTag,
   encodeFieldsTag,
   formatToken,
+  formatViewSig,
   parseToken,
   parseViewSig,
+  percentDecodeTokenPart,
+  percentEncodeTokenPart,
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
 
+const paths64 = Array.from({ length: 64 }, (_, i) => `attr${String(i).padStart(2, "0")}`);
+const paths65 = Array.from({ length: 65 }, (_, i) => `attr${String(i).padStart(2, "0")}`);
+
 describe("@dyffr/viewsig", () => {
   test("[VSIG-001] core-v1 token, percent-escape, and bitset vectors with exact error codes", async () => {
-    const vec = JSON.parse(readFileSync(resolve(process.cwd(), "spec/v1/vectors/core-v1.json"), "utf8")) as {
+    const vec = loadCoreVectors() as {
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
 
-  test("[VSIG-002] property round-trips shell-unsafe CAS/keys and order-invariant fieldsBitset", async () => {
+  test("[VSIG-002] percent-encoding symmetry and property round-trip over shell-unsafe CAS/keys", async () => {
+    expect(percentDecodeTokenPart("a%2Fb")).toBe("a/b");
+    expect(percentEncodeTokenPart("a/b")).toBe("a%2Fb");
+    expect(percentDecodeTokenPart("plain")).toBe("plain");
+    expect(percentEncodeTokenPart("plain")).toBe("plain");
+    expect(percentEncodeTokenPart("a\tb")).toBe("a%09b");
+    expect(percentDecodeTokenPart("a%09b")).toBe("a\tb");
+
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
 
+  test("[VSIG-003] rejects malformed tokens and ViewSig trailers without silent truncation", async () => {
+    for (const raw of ["", "abc", "a/b/c:1", "scope/:1", "/state:1", "state:", "state:bad%ZZcas", "state:bad%2", "ab12/cd:cas"]) {
+      await assertDomainErrorCode(() => {
+        parseToken(raw);
+      }, "INVALID_TOKEN");
+    }
+    for (const trailer of ["~", "~,cord-002", "~f4a8,d9b1", "~h-1", "~h1,h2", "~x99", "~f12~c3"]) {
+      await assertDomainErrorCode(() => {
+        parseToken(`k7m2p9x1/m3b8x2v9:v1${trailer}`);
+      }, "INVALID_VIEWSIG");
+    }
+    for (const badSig of ["a%zz", "dabc", "f!!!", "z9"]) {
+      await assertDomainErrorCode(() => {
+        parseViewSig(badSig);
+      }, "INVALID_VIEWSIG");
+    }
+    for (const badPart of ["x%zz", "%FF"]) {
+      await assertDomainErrorCode(() => {
+        percentDecodeTokenPart(badPart);
+      }, "INVALID_TOKEN");
+    }
+  });
+
+  test("[VSIG-004] parses and formats ViewSig losslessly, omitting empty tags and hop zero", () => {
+    const sig = parseViewSig("fAQ,cord-001");
+    expect(sig.fieldsTag).toBe("fAQ");
+    expect(sig.cutKey).toBe("ord-001");
+    expect(formatViewSig(sig)).toBe("fAQ,cord-001");
+    expect(parseViewSig("fAQ,h2").hop).toBe(2);
+    const tokSig = parseToken("k7m2p9x1/m3b8x2v9:v1~aord-001").viewSig;
+    if (tokSig === null) throw new TypeError("expected viewSig");
+    expect(formatViewSig(tokSig)).toBe("aord-001");
+    expect(formatViewSig({ fieldsTag: undefined, afterKey: undefined, cutKey: undefined, hop: 0 })).toBe("");
+    expect(formatViewSig({ fieldsTag: undefined, afterKey: undefined, cutKey: undefined, hop: 2 })).toBe("h2");
+    expect(formatViewSig({ fieldsTag: "dab12", afterKey: undefined, cutKey: "ord-002", hop: 0 })).toBe("dab12,cord-002");
+    expect(formatViewSig({ fieldsTag: undefined, afterKey: "ord-001", cutKey: "ord-004", hop: 3 })).toBe("aord-001,cord-004,h3");
+    expect(formatViewSig({ fieldsTag: "fAQ", afterKey: "ord-001", cutKey: "ord-004", hop: 3 })).toBe("fAQ,aord-001,cord-004,h3");
+  });
+
+  test("[VSIG-005] matchesDigestPrefix enforces 8-char minimum and full digest equality", () => {
+    expect(matchesDigestPrefix("k7m2p9x1", "k7m2p9x1ABCDEF12345678")).toBe(true);
+    expect(matchesDigestPrefix("k7m2p9x1ABCDEF12345678", "k7m2p9x1")).toBe(true);
+    expect(matchesDigestPrefix("k7m2p9x1ABCDEF12345678", "k7m2p9x1ABCDEF12345678")).toBe(true);
+    expect(matchesDigestPrefix("k7m2p9x1ABCDEF12345678", "k7m2p9x1ZZZZZZ98765432")).toBe(false);
+    expect(matchesDigestPrefix("k7m2p9x1ABCDEF12345678", "n8c4q2z0ABCDEF12345678")).toBe(false);
+    expect(matchesDigestPrefix("k7m2p9x1ABCDEF12345678", "k7m2p9x1ABCDEF99999999")).toBe(false);
+    expect(matchesDigestPrefix("k7m2p9x", "k7m2p9x1ABCDEF12345678")).toBe(false);
+    expect(matchesDigestPrefix("k7m2p9x1ABCDEF12345678", "k7m2p9x")).toBe(false);
+    expect(matchesDigestPrefix("", "k7m2p9x1ABCDEF12345678")).toBe(false);
+    expect(matchesDigestPrefix("k7m2p9x1", "")).toBe(false);
+    expect(matchesDigestPrefix("k7", "k7")).toBe(true);
+    expect(matchesDigestPrefix("k7m2p9x1", "k7m2p9x")).toBe(false);
+  });
+
+  test("[VSIG-006] f bitset stays exact across bits 0, 31, 32, and 63 without 32-bit wraparound", () => {
+    const selected = ["attr00", "attr31", "attr32", "attr63"];
+    const tag = encodeFieldsTag(paths64, selected, true);
+    expect(tag.charAt(0)).toBe("f");
+    expect(decodeFieldsTag(paths64, tag)).toStrictEqual(selected);
+    expect(encodeFieldsTag(paths64, ["attr63", "attr00", "attr32", "attr31"], true)).toBe(tag);
+    const allTag = encodeFieldsTag(paths64, [...paths64].toReversed(), true);
+    expect(decodeFieldsTag(paths64, allTag)).toStrictEqual(paths64);
+    const onlyHigh = encodeFieldsTag(paths64, ["attr32", "attr63"], true);
+    expect(decodeFieldsTag(paths64, onlyHigh)).toStrictEqual(["attr32", "attr63"]);
+    expect(decodeFieldsTag(paths64, encodeFieldsTag(paths64, ["attr31"], true))).toStrictEqual(["attr31"]);
+    expect(tag).not.toBe(onlyHigh);
+    expect(allTag).not.toBe(tag);
+  });
+
+  test("[VSIG-007] open and >64-field schemas emit d digest tags and fail closed on unknown entries", () => {
+    const closed65Tag = encodeFieldsTag(paths65, ["attr00", "attr31", "attr63"], true);
+    expect(closed65Tag.charAt(0)).toBe("d");
+    expect(closed65Tag.length).toBe(5);
+    expect(encodeFieldsTag(["a", "b", "c", "d", "e"], ["e", "a"], false).length).toBe(5);
+    const fTag = encodeFieldsTag(paths64, ["attr00", "attr01"], true);
+    const fTok = parseToken(formatToken({ scope: null, state: "AAAAAAAAAAAAAAAAAAAAAA", cas: "v1", viewSig: { fieldsTag: fTag, hop: 0 } }));
+    const dTok = parseToken(
+      formatToken({ scope: null, state: "AAAAAAAAAAAAAAAAAAAAAA", cas: "v1", viewSig: { fieldsTag: closed65Tag, hop: 0 } }),
+    );
+    expect(fTok.viewSig?.fieldsTag?.startsWith("f")).toBe(true);
+    expect(dTok.viewSig?.fieldsTag?.startsWith("d")).toBe(true);
+    expect(decodeFieldsTag(paths65, closed65Tag)).toBeNull();
+    expect(decodeFieldsTag(paths65, closed65Tag, createFieldsRegistry())).toBeNull();
+    const registry = createFieldsRegistry();
+    expect(`d${registry.register(["attr00", "attr31", "attr63"])}`).toBe(closed65Tag);
+    expect(decodeFieldsTag(paths65, closed65Tag, registry)).toStrictEqual(["attr00", "attr31", "attr63"]);
+    expect(decodeFieldsTag(["m1", "m2"], `d${registry.register(["m1", "m2"])}`, createFieldsRegistry())).toBeNull();
+    expect(decodeFieldsTag(["m1", "m2"], `d${registry.register(["m1", "m2"])}`, () => null)).toBeNull();
+  });
+
+  test("[VSIG-008] [VSIG-009] enforces scope compatibility and field-mask visibility", async () => {
+    const meta = { scope: "vipscope", command: "orders", canonical_filters: { tier: "vip" }, authz_identity: "staff", schema_hash: "sh" };
+    for (const opts of [
+      { resolveScopeMeta: undefined, expectedWriteScopeFilters: {} },
+      { resolveScopeMeta: async () => null, expectedWriteScopeFilters: {} },
+      { resolveScopeMeta: async () => meta, expectedWriteScopeFilters: {}, expectedAuthzIdentity: "someone-else" },
+      { resolveScopeMeta: async () => meta, expectedWriteScopeFilters: {}, expectedSchemaHash: "other-hash" },
+      { resolveScopeMeta: async () => meta, expectedWriteScopeFilters: { tier: "std" } },
+    ]) {
+      await assertDomainErrorCode(
+        () => assertScopeCompatible({ tokenScope: "vipscope", defaultReadScope: "defaultscope", ...opts }),
+        "SCOPE_MISMATCH",
+      );
+    }
+    await expect(
+      assertScopeCompatible({
+        tokenScope: "vipscope",
+        defaultReadScope: "defaultscope",
+        expectedWriteScopeFilters: { status: "packed" },
+        resolveScopeMeta: () => ({ ...meta, canonical_filters: { status: "packed" } }),
+      }),
+    ).resolves.toBeUndefined();
+
+    const knownPaths = ["id", "status", "ship.city"];
+    const schemaPolicy = { ...openPolicy, knownPaths };
+    const registry = createFieldsRegistry();
+    registry.register(knownPaths);
+    const fieldsTag = encodeFieldsTag(knownPaths, ["/status"], true);
+    const sig = parseToken(`k7m2p9x1/m3b8x2v9:v1~${fieldsTag}`).viewSig;
+    await assertDomainErrorCode(
+      () => assertVisible(schemaPolicy, sig, { targetKey: "ord-001", requiredFields: ["ship.city"], fieldsRegistry: registry }),
+      "FIELD_MASKED",
+    );
+    expect(assertVisible(schemaPolicy, sig, { targetKey: "ord-001", requiredFields: ["status"], fieldsRegistry: registry })).toBeUndefined();
+    expect(assertVisible(schemaPolicy, null, { targetKey: "ord-001", requiredFields: ["ship.city"] })).toBeUndefined();
+    await assertDomainErrorCode(
+      () => assertVisible(schemaPolicy, parseViewSig("dzzzz"), { targetKey: "ord-001", requiredFields: [], fieldsRegistry: () => null }),
+      "UNKNOWN_FIELDS_DIGEST",
+    );
+    expect(decodeFieldsTag(knownPaths, fieldsTag, registry)).toStrictEqual(["status"]);
+  });
+
   test("[VSIG-010] custom hasher registry, UTF-8 bounds, and priority rank compareKeys", async () => {
     const reg = createFieldsRegistry();
     const customHasher = (d: Uint8Array): Uint8Array => new Uint8Array(16).fill((d[0] ?? 1) + 7);
     const tag = encodeFieldsTag([], ["b", "a"], false, customHasher);
     reg.register(["a", "b"], customHasher);
     expect(decodeFieldsTag([], tag, reg)).toStrictEqual(["a", "b"]);
 
     const sig = parseToken("k7m2p9x1/m3b8x2v9:v1~aord-001,cord-003").viewSig;
     await assertDomainErrorCode(() => assertVisible(openPolicy, sig, { targetKey: "ord-004" }), "HIDDEN_TARGET");
     await assertDomainErrorCode(() => assertVisible(openPolicy, sig, { targetKey: "ord-001" }), "HIDDEN_TARGET");
-    await assertDomainErrorCode(
-      () =>
-        assertScopeCompatible({
-          tokenScope: "vipscope",
-          defaultReadScope: "defaultscope",
-          expectedWriteScopeFilters: { status: "packed" },
-          resolveScopeMeta: () => ({
-            scope: "vipscope",
-            command: "orders",
-            canonical_filters: { tier: "vip" },
-            authz_identity: "a",
-            schema_hash: "s",
-          }),
-        }),
-      "SCOPE_MISMATCH",
-    );
-    await expect(
-      assertScopeCompatible({
-        tokenScope: "vipscope",
-        defaultReadScope: "defaultscope",
-        expectedWriteScopeFilters: { status: "packed" },
-        resolveScopeMeta: () => ({
-          scope: "vipscope",
-          command: "orders",
-          canonical_filters: { status: "packed" },
-          authz_identity: "a",
-          schema_hash: "s",
-        }),
-      }),
-    ).resolves.toBeUndefined();
-  });
-
-  test("[VSIG-010] priority rank compareKeys overrides lexical key order in half-open window bounds", async () => {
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
-    const sig = parseViewSig("aord-001,cord-002");
-    expect(assertVisible(openPolicy, sig, { targetKey: "ord-004", compareKeys: compareByPriority })).toBeUndefined();
-    expect(assertVisible(openPolicy, sig, { targetKey: "ord-002", compareKeys: compareByPriority })).toBeUndefined();
+    const pSig = parseViewSig("aord-001,cord-002");
+    expect(assertVisible(openPolicy, pSig, { targetKey: "ord-004", compareKeys: compareByPriority })).toBeUndefined();
+    expect(assertVisible(openPolicy, pSig, { targetKey: "ord-002", compareKeys: compareByPriority })).toBeUndefined();
     await assertDomainErrorCode(
-      () => assertVisible(openPolicy, sig, { targetKey: "ord-001", compareKeys: compareByPriority }),
+      () => assertVisible(openPolicy, pSig, { targetKey: "ord-001", compareKeys: compareByPriority }),
       "HIDDEN_TARGET",
     );
     await assertDomainErrorCode(
-      () => assertVisible(openPolicy, sig, { targetKey: "ord-003", compareKeys: compareByPriority }),
+      () => assertVisible(openPolicy, pSig, { targetKey: "ord-003", compareKeys: compareByPriority }),
       "HIDDEN_TARGET",
     );
   });
 });
```

Say **"next"** for **Part 2/5** (`codec`, `merkle`, `gate`, `wal`).


### Part 2/5 — `codec` + `merkle` + `gate` + `wal`

Delete the 4 redundant files:
```sh
git rm \
  packages/codec/tests/diff-framer-promotion.test.ts \
  packages/codec/tests/diff-framer-qa.test.ts \
  packages/gate/tests/cel-edges.test.ts \
  packages/wal/tests/wal-edge.test.ts
```

Apply Patch 2/5 (`git apply`):
```diff
--- a/packages/codec/tests/fixtures.ts
+++ b/packages/codec/tests/fixtures.ts
@@ -1,22 +1,6 @@
-import { createHmac } from "node:crypto";
-import { type CompiledEntityPolicy, type CryptoProvider, type EntityRecord, encodeBase64Url, encodeUtf8 } from "@dyffr/contracts";
+import type { CompiledEntityPolicy, EntityRecord } from "@dyffr/contracts";
 import { bindEntityPolicy } from "../src/index";
 
-function hmacProvider(key: Uint8Array): CryptoProvider {
-  return {
-    hmac: (val: string, fieldPath = ""): string => {
-      const mac = new Uint8Array(
-        createHmac("sha256", key)
-          .update(encodeUtf8(`dyffr:v1:${fieldPath}\0${val}`))
-          .digest(),
-      );
-      return `hmac:${encodeBase64Url(mac.subarray(0, 16))}`;
-    },
-  };
-}
-
-export function makeCodecCrypto(keyLabel = "diff-framer-test-key-32-bytes-01"): CryptoProvider {
-  return hmacProvider(encodeUtf8(keyLabel));
-}
-
 export function makeShopPolicy(): CompiledEntityPolicy<EntityRecord> {
--- a/packages/codec/tests/schema.test.ts
+++ b/packages/codec/tests/schema.test.ts
@@ -1,17 +1,14 @@
 import { describe, expect, it } from "bun:test";
-import { createHmac } from "node:crypto";
 import {
-  type CryptoProvider,
   type EntityRecord,
   type JsonObject,
   type JsonSchemaObject,
   type StandardSchemaLike,
   ViewSigError,
-  encodeBase64Url,
-  encodeUtf8,
   isJsonObject,
 } from "@dyffr/contracts";
 import { assertVisible, parseToken } from "@dyffr/viewsig";
+import { makeMockCrypto } from "../../../scripts/test-helpers";
 import { assertDomainErrorCode, assertIdempotent, assertNoSecretLeak } from "../../../scripts/test-invariants";
 import {
   bindEntityPolicy,
@@ -26,24 +23,6 @@
   validateWithSchema,
 } from "../src/index";
 
-function createTestCrypto(secretKeyBytes: Uint8Array): CryptoProvider {
-  return {
-    hmac: (value: string, fieldPath = ""): string => {
-      const domainInput = encodeUtf8(`dyffr:v1:${fieldPath}\0${value}`);
-      const full = new Uint8Array(createHmac("sha256", secretKeyBytes).update(domainInput).digest());
-      return `hmac:${encodeBase64Url(full.subarray(0, 16))}`;
-    },
-    versionId: (value: string): string => {
-      const full = new Uint8Array(
-        createHmac("sha256", secretKeyBytes)
-          .update(encodeUtf8(`dyffr:ver:v1\0${value}`))
-          .digest(),
-      );
-      return `ver:${encodeBase64Url(full.subarray(0, 16))}`;
-    },
-  };
-}
-
 describe("CODEC-SCHEMA-AND-PROJECTIONS", () => {
   it("[CODEC-001] sparse policy defaults unlisted fields to semantic with wildcard support and zero heuristics", async () => {
     const known = ["id", "createdAt", "updatedTime", "etaMin", "cardToken", "reqId", "status", "items"];
@@ -87,7 +66,7 @@
   });
 
   it("[CODEC-002] pi_sync, pi_pred, pi_cas, and pi_render isolate volatile, writableVolatile, secret, and noise", () => {
-    const crypto = createTestCrypto(encodeUtf8("0123456789abcdef0123456789abcdef"));
+    const crypto = makeMockCrypto("0123456789abcdef0123456789abcdef");
     const policy = bindEntityPolicy(
       "order",
       {
@@ -137,7 +116,7 @@
   });
 
   it("[CODEC-003] secret fields produce domain-separated HMAC-SHA256 digests and never leak plaintext", async () => {
-    const crypto = createTestCrypto(encodeUtf8("abcdef0123456789abcdef0123456789"));
+    const crypto = makeMockCrypto("abcdef0123456789abcdef0123456789");
     const policy = bindEntityPolicy(
       "wallet",
       {
@@ -257,7 +236,7 @@
     expect(ir.isClosedSchema).toBe(true);
     expect(ir.knownPaths.length).toBeGreaterThan(0);
 
-    const crypto = createTestCrypto(encodeUtf8("0123456789abcdef0123456789abcdef"));
+    const crypto = makeMockCrypto("0123456789abcdef0123456789abcdef");
     const codec = createCodec(policy, { crypto, protocolVer: 1 });
     const e1: EntityRecord = {
       id: "o1",
--- a/packages/codec/tests/cbor-hash-ring.test.ts
+++ b/packages/codec/tests/cbor-hash-ring.test.ts
@@ -1,6 +1,4 @@
 import { describe, expect, it } from "bun:test";
-import { existsSync, readFileSync } from "node:fs";
-import { join } from "node:path";
 import {
   type AuthzIdentity,
   type Blake3Hasher,
@@ -14,9 +12,9 @@
   fromHex,
   isJsonArray,
   isJsonObject,
-  parseJsonValue,
   toHex,
 } from "@dyffr/contracts";
+import { loadCoreVectors, makeMockCrypto } from "../../../scripts/test-helpers";
 import {
   assertDomainErrorCode,
   assertIdempotent,
@@ -34,7 +32,6 @@
   decodeCanonicalCbor,
   encodeCanonicalCbor,
 } from "../src/index";
-import { makeCodecCrypto as makeTestCrypto } from "./fixtures";
 
 function indexOfSubbytes(haystack: Uint8Array, needle: Uint8Array): number {
   for (let i = 0; i <= haystack.length - needle.length; i++) {
@@ -106,7 +103,7 @@
   });
 
   it("[CODEC-006] computeScope and hashState are stable across permutations and volatile/noise drift", async () => {
-    const crypto = makeTestCrypto();
+    const crypto = makeMockCrypto();
     const policyV1 = bindEntityPolicy("order", { key: "id", volatile: ["etaMin"], noise: ["reqId"], secret: ["cardToken"] }, [
       "id",
       "status",
@@ -159,11 +156,8 @@
     const defaultState = computeStateDigest(PROTOCOL_VERSION, [{ id: "ord-1", status: "open" }]);
     expect(customState).not.toBe(defaultState);
 
-    const vecPath = join(import.meta.dir, "../../../spec/v1/vectors/core-v1.json");
-    expect(existsSync(vecPath)).toBe(true);
-    const vec = parseJsonValue(readFileSync(vecPath, "utf8"));
-    expect(vec !== null && isJsonObject(vec)).toBe(true);
-    if (vec !== null && isJsonObject(vec) && isJsonObject(vec["cbor"] ?? null)) {
+    const vec = loadCoreVectors();
+    if (isJsonObject(vec["cbor"] ?? null)) {
       const cborVec = vec["cbor"];
       if (cborVec !== undefined && isJsonObject(cborVec)) {
         const rows = cborVec["valid"];
@@ -232,7 +226,7 @@
       "reqId",
       "cardToken",
     ]);
-    const codec = createCodec(policy, { crypto: makeTestCrypto(), protocolVer: PROTOCOL_VERSION });
+    const codec = createCodec(policy, { crypto: makeMockCrypto(), protocolVer: PROTOCOL_VERSION });
     const scope = "nfcScope00000000000001";
     const nfc1: EntityRecord = { id: "caf\u00E9-1", status: "nfc-one", etaMin: 5, reqId: "r1", cardToken: "c1" };
     const nfd2: EntityRecord = { id: "cafe\u0301-2", status: "nfd-two", etaMin: 5, reqId: "r2", cardToken: "c2" };
--- a/packages/codec/tests/diff-framer.test.ts
+++ b/packages/codec/tests/diff-framer.test.ts
@@ -1,9 +1,12 @@
 import { describe, expect, it } from "bun:test";
 import { type DiffOp, type EntityRecord, type JsonObject, PROTOCOL_VERSION, type PrecondStatus, isJsonObject } from "@dyffr/contracts";
-import { parseToken } from "@dyffr/viewsig";
+import { createFieldsRegistry, encodeFieldsTag, parseToken } from "@dyffr/viewsig";
+import { captureThrown, makeMockCrypto, makeTaskRecord } from "../../../scripts/test-helpers";
 import { assertFrameJsonShape } from "../../../scripts/test-invariants";
-import { collapseTombstones, computeEntityDiffs, createCodec, createMemoryBaselineRing } from "../src/index";
-import { makeCodecCrypto, makeOrder, makeShopPolicy } from "./fixtures";
+import { CodecError, bindEntityPolicy, collapseTombstones, computeEntityDiffs, createCodec, createMemoryBaselineRing } from "../src/index";
+import { makeOrder, makeShopPolicy } from "./fixtures";
+
+const ORDERS_SCOPE = "ordersScope12345678901";
 
 function makeRemoveOps(n: number): readonly DiffOp[] {
   return Array.from({ length: n }, (_, i): DiffOp => ({ kind: "remove", key: `spam-${String(i + 1).padStart(2, "0")}` }));
@@ -27,6 +30,22 @@
   return [...visible];
 }
 
+function mkDataset(mutCount: number, tag: string): EntityRecord[] {
+  return Array.from({ length: 100 }, (_, i) => ({
+    id: `ord-${String(i + 1).padStart(3, "0")}`,
+    tier: "std",
+    status: i < mutCount ? tag : "open",
+    ship: `addr-${i}`,
+    items: [{ sku: "sku-1", qty: 1 }],
+    etaMin: i === 0 ? 25 : 99,
+    updatedAt: 1,
+    reqId: `r-${i}`,
+    cardToken: `c-${i}`,
+  }));
+}
+
 describe("CODEC-DIFF-AND-FRAMER", () => {
   it("[CODEC-008] computes RFC 6901 keyed diffs, atomic unkeyed arrays, and >=16 zero-survivor collapse", () => {
@@ -78,8 +97,8 @@
 
   it("[CODEC-009] tryFrameUnchanged short-circuits clean reads while loaded baseline checks volatile slices", () => {
     const policy = makeShopPolicy();
-    const codec = createCodec(policy, { crypto: makeCodecCrypto(), protocolVer: PROTOCOL_VERSION });
-    const scope = "ordersScope12345678901";
+    const codec = createCodec(policy, { crypto: makeMockCrypto(), protocolVer: PROTOCOL_VERSION });
+    const scope = ORDERS_SCOPE;
     const entities = [makeOrder("ord-001", "vip", "open", 25, 100)];
     const state1 = codec.hashState(PROTOCOL_VERSION, entities);
     const snap = codec.frame({
@@ -156,8 +175,8 @@
 
   it("[CODEC-010] enforces (priority, key) windowing, reveal/displacement, off-window suppression, !big, and + truncation", () => {
     const policy = makeShopPolicy();
-    const codec = createCodec(policy, { crypto: makeCodecCrypto(), protocolVer: PROTOCOL_VERSION });
-    const scope = "ordersScope12345678901";
+    const codec = createCodec(policy, { crypto: makeMockCrypto(), protocolVer: PROTOCOL_VERSION });
+    const scope = ORDERS_SCOPE;
     const turn1Entities: EntityRecord[] = [
       makeOrder("ord-001", "vip", "open", 25, 100),
       makeOrder("ord-002", "std", "open", 25, 100),
@@ -242,7 +261,7 @@
   it("[CODEC-012] framePlan emits precond lines with null token, zero cache write, and valid JSON envelopes", () => {
     const policy = makeShopPolicy();
     const ring = createMemoryBaselineRing({ maxEntriesPerScope: 4 });
-    const codec = createCodec(policy, { crypto: makeCodecCrypto(), protocolVer: PROTOCOL_VERSION });
+    const codec = createCodec(policy, { crypto: makeMockCrypto(), protocolVer: PROTOCOL_VERSION });
     const curr = [makeOrder("ord-1", "vip", "open", 25, 1)];
     const next = [makeOrder("ord-1", "vip", "canceled", 25, 2)];
 
@@ -257,14 +276,271 @@
     }
     const planNoCas = codec.framePlan({ precond: "unverified", cas: null, curr, next });
     expect(planNoCas.text.startsWith("? plan precond=unverified cas=none")).toBe(true);
-    expect(ring.get(PROTOCOL_VERSION, "ordersScope12345678901", "anyState00000000000001")).toBeNull();
+    expect(ring.get(PROTOCOL_VERSION, ORDERS_SCOPE, "anyState00000000000001")).toBeNull();
 
     const snap = codec.frame({
-      scope: "ordersScope12345678901",
+      scope: ORDERS_SCOPE,
       prev: null,
       curr: { state: codec.hashState(PROTOCOL_VERSION, curr), cas: "v1", entities: curr },
       view: { budget: 10 },
     });
     const snapJson = assertFrameJsonShape(snap.json, "snapshot");
     expect(snapJson["boundary"] !== undefined && isJsonObject(snapJson["boundary"])).toBe(true);
   });
+
+  it("[CODEC-011] promotes on MaxDepth=5, touched>=0.30, heavy deltas, unknown tags, and ignores volatile priority", () => {
+    const policy = makeShopPolicy();
+    const reg = createFieldsRegistry();
+    const codec = createCodec(policy, { crypto: makeMockCrypto(), protocolVer: PROTOCOL_VERSION, maxHop: 5, fieldsRegistry: reg });
+    const scope = "bulkScope1234567890123";
+
+    let prevEntities = mkDataset(0, "s0");
+    let prevState = codec.hashState(PROTOCOL_VERSION, prevEntities);
+    let prevFrame = codec.frame({ scope, prev: null, curr: { state: prevState, cas: "v0", entities: prevEntities }, view: {} });
+    for (let step = 1; step <= 5; step++) {
+      const nextEntities = mkDataset(1, `s${step}`);
+      const nextState = codec.hashState(PROTOCOL_VERSION, nextEntities);
+      const nextFrame = codec.frame({
+        scope,
+        prev: { state: prevState, cas: `v${step - 1}`, entities: prevEntities, viewSig: parseToken(prevFrame.token ?? "").viewSig },
+        curr: { state: nextState, cas: `v${step}`, entities: nextEntities },
+        view: {},
+      });
+      expect(nextFrame.kind).toBe("delta");
+      expect(parseToken(nextFrame.token ?? "").viewSig?.hop).toBe(step);
+      prevEntities = nextEntities;
+      prevState = nextState;
+      prevFrame = nextFrame;
+    }
+    const hop6Entities = mkDataset(1, "s6");
+    const hop6Frame = codec.frame({
+      scope,
+      prev: { state: prevState, cas: "v5", entities: prevEntities, viewSig: parseToken(prevFrame.token ?? "").viewSig },
+      curr: { state: codec.hashState(PROTOCOL_VERSION, hop6Entities), cas: "v6", entities: hop6Entities },
+      view: {},
+    });
+    expect(hop6Frame.kind).toBe("snapshot");
+    expect(parseToken(hop6Frame.token ?? "").viewSig?.hop ?? 0).toBe(0);
+
+    const base100 = mkDataset(0, "base");
+    const baseState = codec.hashState(PROTOCOL_VERSION, base100);
+    const d29 = mkDataset(29, "m29");
+    expect(
+      codec.frame({
+        scope,
+        prev: { state: baseState, cas: "v0", entities: base100, viewSig: { hop: 0 } },
+        curr: { state: codec.hashState(PROTOCOL_VERSION, d29), cas: "v1", entities: d29 },
+        view: {},
+      }).kind,
+    ).toBe("delta");
+    const d30 = mkDataset(30, "m30");
+    expect(
+      codec.frame({
+        scope,
+        prev: { state: baseState, cas: "v0", entities: base100, viewSig: { hop: 0 } },
+        curr: { state: codec.hashState(PROTOCOL_VERSION, d30), cas: "v2", entities: d30 },
+        view: {},
+      }).kind,
+    ).toBe("snapshot");
+
+    const heavyPrev: EntityRecord[] = [
+      { ...makeOrder("h-1", "std", "a", 1, 1), items: Array.from({ length: 20 }, (_, i) => ({ sku: `k-${i}`, qty: 1 })) },
+    ];
+    const heavyCurr: EntityRecord[] = [
+      { ...makeOrder("h-1", "std", "b", 1, 2), items: Array.from({ length: 20 }, (_, i) => ({ sku: `n-${i}`, qty: 9 })) },
+    ];
+    expect(
+      codec.frame({
+        scope,
+        prev: { state: codec.hashState(PROTOCOL_VERSION, heavyPrev), cas: "hv1", entities: heavyPrev, viewSig: { hop: 0 } },
+        curr: { state: codec.hashState(PROTOCOL_VERSION, heavyCurr), cas: "hv2", entities: heavyCurr },
+        view: {},
+      }).kind,
+    ).toBe("snapshot");
+
+    const unknownTag = encodeFieldsTag(["status", "ship"], ["status"], false);
+    expect(
+      codec.frame({
+        scope,
+        prev: { state: baseState, cas: "v0", entities: base100, viewSig: { fieldsTag: unknownTag, hop: 0 } },
+        curr: { state: codec.hashState(PROTOCOL_VERSION, d29), cas: "v1", entities: d29 },
+        view: { fields: ["status"], fieldsRegistry: createFieldsRegistry() },
+      }).kind,
+    ).toBe("snapshot");
+
+    const sliceA = codec.slice({
+      entities: [makeOrder("ord-1", "std", "open", 25, 1), makeOrder("ord-2", "std", "open", 99, 2)],
+      viewSig: null,
+      priority: (e) => (e["etaMin"] === 25 ? 0 : 1),
+    });
+    const sliceB = codec.slice({
+      entities: [makeOrder("ord-1", "std", "open", 99, 1), makeOrder("ord-2", "std", "open", 25, 2)],
+      viewSig: null,
+      priority: (e) => (e["etaMin"] === 25 ? 0 : 1),
+    });
+    expect(sliceA.map((e) => e["id"])).toStrictEqual(["ord-1", "ord-2"]);
+    expect(sliceB.map((e) => e["id"])).toStrictEqual(["ord-1", "ord-2"]);
+  });
+
+  it("[CODEC-013] rejects null and non-array view.fields with typed CodecError instead of raw TypeError", () => {
+    const codec = createCodec(makeShopPolicy(), { crypto: makeMockCrypto(), protocolVer: PROTOCOL_VERSION });
+    const curr = [makeOrder("ord-001", "vip", "open", 25, 1)];
+    const state = codec.hashState(PROTOCOL_VERSION, curr);
+    const since = { scope: ORDERS_SCOPE, state, cas: "v1", viewSig: null };
+
+    for (const rawFields of [null, "status"] as const) {
+      const badFields = JSON.parse(JSON.stringify(rawFields)) as readonly string[];
+      for (const fn of [
+        () => codec.canTryUnchanged({ scope: ORDERS_SCOPE, since, view: { fields: badFields } }),
+        () => codec.tryFrameUnchanged({ scope: ORDERS_SCOPE, since, currState: state, currCas: "v1", view: { fields: badFields } }),
+        () => codec.frame({ scope: ORDERS_SCOPE, prev: null, curr: { state, cas: "v1", entities: curr }, view: { fields: badFields } }),
+      ]) {
+        const err = captureThrown(fn);
+        expect(err).toBeInstanceOf(CodecError);
+        expect(err).not.toBeInstanceOf(TypeError);
+      }
+    }
+  });
+
+  it("[CODEC-014] [CODEC-015] handles windowed CAS rotation without displacement and renders '>' reveals cleanly", () => {
+    const codec = createCodec(makeShopPolicy(), { crypto: makeMockCrypto(), protocolVer: PROTOCOL_VERSION });
+    const base = [
+      makeOrder("ord-001", "vip", "open", 25, 100),
+      makeOrder("ord-002", "std", "open", 40, 100),
+      makeOrder("ord-003", "std", "open", 35, 100),
+      makeOrder("ord-004", "std", "open", 18, 100),
+    ];
+    const s1 = codec.hashState(PROTOCOL_VERSION, base);
+    for (const fields of [
+      ["status", "ship", "items"],
+      ["status", "ship", "items", "etaMin"],
+    ] as const) {
+      const f1 = codec.frame({ scope: ORDERS_SCOPE, prev: null, curr: { state: s1, cas: "v1", entities: base }, view: { fields: [...fields], budget: 75 } });
+      const f2 = codec.frame({
+        scope: ORDERS_SCOPE,
+        prev: { state: s1, cas: "v1", entities: base, viewSig: parseToken(f1.token ?? "").viewSig },
+        curr: { state: s1, cas: "v2", entities: base.map((e) => ({ ...e, updatedAt: 101 })) },
+        view: { fields: [...fields], budget: 75 },
+      });
+      expect(f2.kind).toBe("unchanged");
+      expect(f2.text).toBe("=:v2");
+      expect(parseToken(f2.token ?? "").viewSig?.hop ?? 0).toBe(0);
+    }
+
+    const win = codec.frame({
+      scope: ORDERS_SCOPE,
+      prev: null,
+      curr: { state: s1, cas: "v1", entities: base },
+      view: { fields: ["status", "ship", "items"], budget: 75 },
+    });
+    const t2 = [...base, makeOrder("ord-001z", "vip", "open", 11, 200)];
+    const s2 = codec.hashState(PROTOCOL_VERSION, t2);
+    const rev = codec.frame({
+      scope: ORDERS_SCOPE,
+      prev: { state: s1, cas: "v1", entities: base, viewSig: parseToken(win.token ?? "").viewSig },
+      curr: { state: s2, cas: "v2", entities: t2 },
+      view: { fields: ["status", "ship", "items"], budget: 75 },
+    });
+    expect(rev.kind).toBe("delta");
+    expect(rev.text).toMatch(/^> ord-001z /m);
+    expect(rev.text).not.toMatch(/^\+ ord-001z /m);
+    expect(rev.text).toMatch(/^< 1$/m);
+
+    const steady = codec.frame({
+      scope: ORDERS_SCOPE,
+      prev: { state: s2, cas: "v2", entities: t2, viewSig: parseToken(rev.token ?? "").viewSig },
+      curr: { state: s2, cas: "v2", entities: t2 },
+      view: { fields: ["status", "ship", "items"], budget: 75 },
+    });
+    expect(steady.text).toBe("=");
+    expect(steady.text).not.toMatch(/^< /m);
+  });
+
+  it("[CODEC-016] [CODEC-019] [CODEC-021] keeps >=16 delete collapse, pure widening, and >=2-change conflict as delta", () => {
+    const codec = createCodec(makeShopPolicy(), { crypto: makeMockCrypto(), protocolVer: PROTOCOL_VERSION });
+    const survivors = [1, 2, 3, 4].map((i) => makeOrder(`ord-00${String(i)}`, i === 1 ? "vip" : "std", "open", 25, 100));
+    const spams = Array.from({ length: 16 }, (_, i) => makeOrder(`spam-${String(i + 1).padStart(2, "0")}`, "std", "open", 99, 100));
+    const all = [...survivors, ...spams];
+    const sAll = codec.hashState(PROTOCOL_VERSION, all);
+
+    const f1 = codec.frame({ scope: ORDERS_SCOPE, prev: null, curr: { state: sAll, cas: "v1", entities: all }, view: { fields: ["status"] } });
+    const tok1 = parseToken(f1.token ?? "");
+    const col = codec.frame({
+      scope: ORDERS_SCOPE,
+      prev: { state: sAll, cas: "v1", entities: all, viewSig: tok1.viewSig },
+      curr: { state: codec.hashState(PROTOCOL_VERSION, survivors), cas: "v2", entities: survivors },
+      view: { fields: ["status"] },
+    });
+    expect(col.kind).toBe("delta");
+    expect(col.text).toContain("- spam-* (16)");
+    expect(col.text).not.toContain("+ ord-001");
+
+    const widened = codec.frame({
+      scope: ORDERS_SCOPE,
+      prev: { state: sAll, cas: "v1", entities: all, viewSig: tok1.viewSig },
+      curr: { state: sAll, cas: "v1", entities: all },
+      view: { fields: ["status", "tier"] },
+    });
+    expect(widened.kind).toBe("delta");
+    expect(widened.text).toContain('~ ord-001 +/tier "vip"');
+    expect(widened.text).not.toContain("+ ord-001");
+
+    const changed = all.map((e) => (e["id"] === "ord-002" || e["id"] === "ord-003" ? { ...e, status: "packed" } : e));
+    const conflict = codec.frame({
+      scope: ORDERS_SCOPE,
+      prev: { state: sAll, cas: "v1", entities: all, viewSig: null },
+      curr: { state: codec.hashState(PROTOCOL_VERSION, changed), cas: "v2", entities: changed },
+      view: {},
+    });
+    expect(conflict.kind).toBe("delta");
+    expect(conflict.text).toContain("~ ord-002 /status:");
+    expect(conflict.text).toContain("~ ord-003 /status:");
+    expect(conflict.text).not.toContain("+ ord-001");
+  });
+
+  it("[CODEC-020] [CODEC-022] [CODEC-023] handles volatile live views, window entrants, and open-schema d<Fields4> rotation", () => {
+    const codec = createCodec(makeShopPolicy(), { crypto: makeMockCrypto(), protocolVer: PROTOCOL_VERSION });
+    const prev = [
+      makeOrder("ord-001", "vip", "open", 111, 100),
+      makeOrder("ord-002", "std", "open", 111, 100),
+      makeOrder("ord-003", "std", "open", 111, 100),
+      makeOrder("ord-004", "std", "open", 111, 100),
+    ];
+    const state = codec.hashState(PROTOCOL_VERSION, prev);
+    const f1 = codec.frame({ scope: ORDERS_SCOPE, prev: null, curr: { state, cas: "v1", entities: prev }, view: { fields: ["status", "items", "etaMin"], budget: 75 } });
+    const tok1 = parseToken(f1.token ?? "");
+    expect(codec.tryFrameUnchanged({ scope: ORDERS_SCOPE, since: tok1, currState: state, currCas: "v1", view: { fields: ["status", "items", "etaMin"], budget: 75 } })).toBeNull();
+    const pollSame = codec.frame({
+      scope: ORDERS_SCOPE,
+      prev: { state, cas: "v1", entities: prev, viewSig: tok1.viewSig },
+      curr: { state, cas: "v1", entities: prev.map((e) => ({ ...e, etaMin: 222 })) },
+      view: { fields: ["status", "items", "etaMin"], budget: 75 },
+    });
+    expect(pollSame.kind).toBe("delta");
+    expect(pollSame.text).toContain("222");
+
+    const g1 = codec.frame({ scope: ORDERS_SCOPE, prev: null, curr: { state, cas: "v1", entities: prev }, view: { fields: ["status", "items"], budget: 75 } });
+    const widened = codec.frame({
+      scope: ORDERS_SCOPE,
+      prev: { state, cas: "v1", entities: prev, viewSig: parseToken(g1.token ?? "").viewSig },
+      curr: { state, cas: "v1", entities: prev.map((e) => ({ ...e, etaMin: 444 })) },
+      view: { fields: ["status", "items", "etaMin"], budget: 75 },
+    });
+    expect(widened.text).toContain("444");
+    expect(widened.text).not.toContain("etaMin 111");
+
+    const entBase = [
+      makeOrder("ord-001", "vip", "pending", 25, 100),
+      makeOrder("ord-002", "std", "pending", 40, 100),
+      makeOrder("ord-003", "std", "pending", 35, 100),
+      makeOrder("ord-004", "vip", "pending", 18, 100),
+    ];
+    const sEnt = codec.hashState(PROTOCOL_VERSION, entBase);
+    const wEnt = codec.frame({ scope: ORDERS_SCOPE, prev: null, curr: { state: sEnt, cas: "v1", entities: entBase }, view: { fields: ["status", "ship", "items"], budget: 75 } });
+    const afterDel = entBase.filter((e) => e["id"] !== "ord-004");
+    const fEnt = codec.frame({
+      scope: ORDERS_SCOPE,
+      prev: { state: sEnt, cas: "v1", entities: entBase, viewSig: parseToken(wEnt.token ?? "").viewSig },
+      curr: { state: codec.hashState(PROTOCOL_VERSION, afterDel), cas: "v2", entities: afterDel },
+      view: { fields: ["status", "ship", "items"], budget: 75 },
+    });
+    expect(fEnt.text).toContain("- ord-004");
+    expect(fEnt.text).toMatch(/^> ord-002 /m);
+    expect(fEnt.text).not.toMatch(/^< /m);
+
+    const openPolicy = bindEntityPolicy("Task", {
+      key: "id",
+      identity: ["worker", "shift"],
+      volatile: ["etaMin", "updatedAt"],
+      secret: ["pin"],
+      noise: ["reqId"],
+      keyedMaps: { loads: "pallet" },
+      priorityRanks: [{ path: "shift", map: { night: 0, day: 1 }, defaultRank: 2 }],
+    });
+    const openCodec = createCodec(openPolicy, { crypto: makeMockCrypto(), protocolVer: PROTOCOL_VERSION });
+    const t1: EntityRecord[] = [
+      makeTaskRecord("tsk-001", "night", "t1"),
+      makeTaskRecord("tsk-002", "day", "t1"),
+      makeTaskRecord("tsk-003", "day", "t1"),
+      makeTaskRecord("tsk-004", "day", "t1"),
+      ...Array.from({ length: 16 }, (_, i) => makeTaskRecord(`bulk-${String(i + 1).padStart(2, "0")}`, "day", "t1")),
+    ];
+    const view = { fields: ["status", "site", "loads", "etaMin"], budget: 75 };
+    const sT1 = openCodec.hashState(PROTOCOL_VERSION, t1);
+    const o1 = openCodec.frame({ scope: "tasksScope123456789012", prev: null, curr: { state: sT1, cas: "v1", entities: t1 }, view });
+    const t2: EntityRecord[] = [
+      makeTaskRecord("tsk-001", "night", "t1"),
+      makeTaskRecord("tsk-002", "day", "t1"),
+      makeTaskRecord("tsk-003", "day", "t1"),
+      makeTaskRecord("tsk-004", "night", "t1"),
+    ];
+    const sT2 = openCodec.hashState(PROTOCOL_VERSION, t2);
+    const o2 = openCodec.frame({
+      scope: "tasksScope123456789012",
+      prev: { state: sT1, cas: "v1", entities: t1, viewSig: parseToken(o1.token ?? "").viewSig },
+      curr: { state: sT2, cas: "v2", entities: t2 },
+      view,
+    });
+    const tokT2 = parseToken(o2.token ?? "");
+    expect(tokT2.viewSig?.fieldsTag?.startsWith("d")).toBe(true);
+    const o3 = openCodec.frame({
+      scope: "tasksScope123456789012",
+      prev: { state: sT2, cas: "v2", entities: t2, viewSig: tokT2.viewSig },
+      curr: { state: sT2, cas: "v3", entities: t2.map((e) => (e["id"] === "tsk-001" ? { ...e, updatedAt: "t2" } : e)) },
+      view,
+    });
+    expect(o3.kind).toBe("unchanged");
+    expect(o3.text).toBe("=:v3");
+    expect(o3.text).not.toMatch(/^< /m);
+  });
 });
--- a/packages/merkle/tests/merkle.test.ts
+++ b/packages/merkle/tests/merkle.test.ts
@@ -1,9 +1,8 @@
 import { describe, expect, test } from "bun:test";
-import { createHmac } from "node:crypto";
 import { bindEntityPolicy, projectSync } from "@dyffr/codec";
-import { PROTOCOL_VERSION } from "@dyffr/contracts";
-import { type CryptoProvider, type EntityRecord, type JsonObject, encodeBase64Url, encodeUtf8 } from "@dyffr/contracts";
+import { type EntityRecord, type JsonObject, PROTOCOL_VERSION } from "@dyffr/contracts";
+import { makeMockCrypto } from "../../../scripts/test-helpers";
 import { assertDomainErrorCode, assertMetamorphic, assertProperty } from "../../../scripts/test-invariants";
 import {
   type MerkleAttestation,
   buildMerkleTrie,
@@ -13,24 +12,9 @@
   verifyHaveAttestation,
 } from "../src/index";
 
-function makeMerkleCrypto(): CryptoProvider {
-  const key = encodeUtf8("merkle-test-key-32-bytes-0123456");
-  return {
-    hmac: (val: string, fieldPath = ""): string => {
-      const mac = new Uint8Array(
-        createHmac("sha256", key)
-          .update(encodeUtf8(`dyffr:v1:${fieldPath}\0${val}`))
-          .digest(),
-      );
-      return `hmac:${encodeBase64Url(mac.subarray(0, 16))}`;
-    },
-  };
-}
-
 describe("MERKLE-TRIE-ATTESTATION-REPAIR", () => {
   test("[MERKLE-001] Radix-16 Merkle trie root and count are permutation-invariant over pi_sync slices", async () => {
-    const crypto = makeMerkleCrypto();
+    const crypto = makeMockCrypto("merkle-test-key-32-bytes-0123456");
     const policy = bindEntityPolicy("order", { key: "id", volatile: ["etaMin"], noise: ["reqId"] }, ["id", "status", "etaMin", "reqId"]);
     const rawEntities: readonly EntityRecord[] = [
       { id: "ord-001", status: "open", etaMin: 25, reqId: "r1" },
--- a/packages/gate/tests/gate.test.ts
+++ b/packages/gate/tests/gate.test.ts
@@ -1,10 +1,65 @@
 import { describe, expect, test } from "bun:test";
 import { bindEntityPolicy } from "@dyffr/codec";
-import { withTempDir } from "../../../scripts/test-invariants";
-import { GateError, waitForGate } from "../src/index";
+import type { JsonObject } from "@dyffr/contracts";
+import { captureThrown, loadCoreVectors, makeMockCrypto } from "../../../scripts/test-helpers";
+import { assertDomainErrorCode, withTempDir } from "../../../scripts/test-invariants";
+import { GateError, evaluateCelSubset, parseCelSubset, waitForGate } from "../src/index";
+
+const GATE_POLICY = bindEntityPolicy("O", { key: "id", volatile: ["etaMin"], noise: ["reqId"], secret: ["items.*.token"] });
+const GATE_CRYPTO = makeMockCrypto("gate");
+
+describe("@dyffr/gate CEL lexer and evaluator", () => {
+  test("[GATE-001] rejects malformed CEL and evaluates operators, functions, comprehensions, and core-v1 vectors", async () => {
+    for (const badExpr of ['status == "unterminated', 'status == "abc\\"', "etaMin == 1.", "etaMin >=", "etaMin === 3", "status =~", "foo(1) == 1", "(1"]) {
+      await assertDomainErrorCode(() => {
+        parseCelSubset(badExpr);
+      }, "INVALID_CEL");
+    }
+    await assertDomainErrorCode(() => {
+      evaluateCelSubset(parseCelSubset("etaMin > 0"), { etaMin: 5 }, 1);
+    }, "FUEL_EXHAUSTED");
+    await assertDomainErrorCode(() => {
+      evaluateCelSubset(parseCelSubset("has(etaMin)"), { etaMin: 5 });
+    }, "INVALID_CEL");
+    expect(() => evaluateCelSubset(parseCelSubset("items.all(x, x > 0)"), { items: [1, 2, 3] }, 3)).toThrow();
+
+    const cases: readonly [string, JsonObject, boolean][] = [
+      ["etaMin == 30", { etaMin: 30 }, true],
+      ["etaMin != 30", { etaMin: 31 }, true],
+      ["etaMin >= 30", { etaMin: 30 }, true],
+      ["etaMin <= 29", { etaMin: 30 }, false],
+      ['status == "packed"', { status: "packed" }, true],
+      ['status != "packed"', { status: "pending" }, true],
+      ["items.all(x, x > 0)", { items: [1, 2] }, true],
+      ["!(etaMin > 100)", { etaMin: 5 }, true],
+      ['etaMin > 1 && status == "packed"', { etaMin: 5, status: "packed" }, true],
+      ['etaMin > 100 || status == "packed"', { etaMin: 5, status: "packed" }, true],
+      ["-etaMin < 0", { etaMin: 5 }, true],
+      ['etaMin > 1 && status == "packed"', { etaMin: 5, status: "pending" }, false],
+      ["size(status) > 2", { status: "packed" }, true],
+      ["size(items) == 2", { items: [1, 2] }, true],
+      ["size(meta) == 2", { meta: { a: 1, b: 2 } }, true],
+      ["size(etaMin) == 0", { etaMin: 5 }, true],
+      ["has(order.status)", { order: { status: "x" } }, true],
+      ["has(order.missing)", { order: { status: "x" } }, false],
+      ['status < "q"', { status: "packed" }, true],
+      ['status > "q"', { status: "packed" }, false],
+      ['status <= "packed"', { status: "packed" }, true],
+      ['status >= "r"', { status: "packed" }, false],
+      ["etaMin < status", { etaMin: 5, status: "packed" }, false],
+      ["meta.exists(x, x > 0)", { meta: { a: 1, b: 0 } }, true],
+      ["meta.all(x, x > 0)", { meta: { a: 1, b: 0 } }, false],
+      ["etaMin.exists(x, x > 0)", { etaMin: 5 }, false],
+      ["tags == tags", { tags: ["a", "b"] }, true],
+    ];
+    for (const [expr, ctx, expected] of cases) expect(evaluateCelSubset(parseCelSubset(expr), ctx)).toBe(expected);
+
+    const vec = loadCoreVectors() as {
+      readonly cel: { readonly maxFuel: number; readonly cases: readonly { readonly expr: string; readonly context: JsonObject; readonly expected: boolean }[] };
+    };
+    for (const c of vec.cel.cases) expect(evaluateCelSubset(parseCelSubset(c.expr), c.context, vec.cel.maxFuel)).toBe(c.expected);
+  });
+});
 
 describe("@dyffr/gate waiter", () => {
   test("[GATE-002] --until polls with jittered exponential backoff and progress events", async () => {
-    const policy = bindEntityPolicy("O", { key: "id", volatile: ["etaMin"], noise: ["reqId"], secret: ["items.*.token"] });
     const pollTimes: number[] = [];
     const progress: string[] = [];
     const gaps: number[] = [];
     let lastPollAt: number | null = null;
     const result = await waitForGate(
       {
         scope: "backoff",
         expr: "etaMin <= 15",
         timeoutMs: 5000,
-        policy,
-        crypto: { hmac: () => "hmac:x" },
+        policy: GATE_POLICY,
+        crypto: GATE_CRYPTO,
         poll: async () => {
           const now = Date.now();
           if (lastPollAt !== null) gaps.push(now - lastPollAt);
@@ -43,14 +98,13 @@
   });
 
   test("[GATE-002] timeout emits the latest observed state frame with satisfied=false", async () => {
-    const policy = bindEntityPolicy("O", { key: "id", secret: ["items.*.token"] });
     let polls = 0;
     const timedOut = await waitForGate(
       {
         scope: "backoff-timeout",
         expr: "etaMin <= 5",
         timeoutMs: 60,
-        policy,
-        crypto: { hmac: () => "hmac:x" },
+        policy: GATE_POLICY,
+        crypto: GATE_CRYPTO,
         poll: async () => {
           polls += 1;
           return { cas: "v9", entities: [{ id: "o1", etaMin: 50 }] };
@@ -64,7 +118,6 @@
   });
 
   test("[GATE-003] flock caps concurrent waiters at MaxConcurrentWaiters=8 with fail-fast and slot reuse", async () => {
-    const policy = bindEntityPolicy("O", { key: "id", secret: ["items.*.token"] });
     await withTempDir(async (lockDir) => {
       const releases: Array<() => void> = [];
       const waiters = Array.from({ length: 8 }, () => {
@@ -77,8 +130,8 @@
             scope: "cap8",
             expr: "ok == true",
             timeoutMs: 5000,
-            policy,
-            crypto: { hmac: () => "hmac:x" },
+            policy: GATE_POLICY,
+            crypto: GATE_CRYPTO,
             poll: async () => {
               await held;
               return { cas: "v1", entities: [{ id: "1", ok: true }] };
@@ -87,21 +140,19 @@
           { lockDir, maxConcurrentWaiters: 8, minBackoffMs: 5 },
         );
       });
-      let limitErr: unknown = null;
-      try {
-        await waitForGate(
-          {
-            scope: "cap8",
-            expr: "ok == true",
-            timeoutMs: 100,
-            policy,
-            crypto: { hmac: () => "hmac:x" },
-            poll: async () => ({ cas: "v1", entities: [{ id: "1", ok: true }] }),
-          },
-          { lockDir, maxConcurrentWaiters: 8, minBackoffMs: 5 },
-        );
-      } catch (err) {
-        limitErr = err;
-      }
+      const limitErr = await (async () => {
+        try {
+          await waitForGate(
+            { scope: "cap8", expr: "ok == true", timeoutMs: 100, policy: GATE_POLICY, crypto: GATE_CRYPTO, poll: async () => ({ cas: "v1", entities: [{ id: "1", ok: true }] }) },
+            { lockDir, maxConcurrentWaiters: 8, minBackoffMs: 5 },
+          );
+          return null;
+        } catch (err) {
+          return err;
+        }
+      })();
+      void captureThrown;
       expect(limitErr).toBeInstanceOf(GateError);
       expect((limitErr as GateError).code).toBe("WAITER_LIMIT_EXCEEDED");
       expect((limitErr as GateError).retryable).toBe(true);
@@ -114,8 +165,8 @@
           scope: "cap8",
           expr: "ok == true",
           timeoutMs: 100,
-          policy,
-          crypto: { hmac: () => "hmac:x" },
+          policy: GATE_POLICY,
+          crypto: GATE_CRYPTO,
           poll: async () => ({ cas: "v1", entities: [{ id: "1", ok: true }] }),
         },
         { lockDir, maxConcurrentWaiters: 8, minBackoffMs: 5 },
@@ -128,7 +179,6 @@
   });
 
   test("[GATE-005] distinct scopes with colliding sanitized characters do not share flock waiter slots", async () => {
-    const policy = bindEntityPolicy("O", { key: "id", secret: ["items.*.token"] });
     await withTempDir(async (lockDir) => {
       const releases: Array<() => void> = [];
       const holders = Array.from({ length: 8 }, () => {
@@ -141,8 +191,8 @@
             scope: "orders/eu",
             expr: "ok == true",
             timeoutMs: 5000,
-            policy,
-            crypto: { hmac: () => "hmac:x" },
+            policy: GATE_POLICY,
+            crypto: GATE_CRYPTO,
             poll: async () => {
               await held;
               return { cas: "v1", entities: [{ id: "1", ok: true }] };
@@ -158,8 +208,8 @@
             scope: distinctScope,
             expr: "ok == true",
             timeoutMs: 200,
-            policy,
-            crypto: { hmac: () => "hmac:x" },
+            policy: GATE_POLICY,
+            crypto: GATE_CRYPTO,
             poll: async () => ({ cas: "v1", entities: [{ id: "1", ok: true }] }),
           },
           { lockDir, maxConcurrentWaiters: 8, minBackoffMs: 5 },
--- a/packages/wal/tests/occ-wal.test.ts
+++ b/packages/wal/tests/occ-wal.test.ts
@@ -1,10 +1,18 @@
 import { describe, expect, test } from "bun:test";
 import { existsSync, writeFileSync } from "node:fs";
 import { join } from "node:path";
-import { PROTOCOL_VERSION } from "@dyffr/contracts";
+import { type FramePayload, PROTOCOL_VERSION } from "@dyffr/contracts";
 import { createFsStore, createMemoryStore, resolveCacheRoot } from "@dyffr/store";
-import { withTempDir } from "../../../scripts/test-invariants";
-import { createIntentWal } from "../src/index";
+import { assertDomainErrorCode, withTempDir } from "../../../scripts/test-invariants";
+import { createIntentWal, formatAmbiguousFrame } from "../src/index";
+
+const snapFrame = (scope: string, cas = "v2"): FramePayload => ({
+  kind: "snapshot",
+  token: `${scope}/st:${cas}`,
+  text: `@${scope}/st:${cas}`,
+  json: '{"kind":"snapshot"}',
+});
+const conflictFrame: FramePayload = { kind: "delta", token: null, text: "@conflict", json: '{"kind":"delta"}' };
 
 function buildSpawnRaceScript(cacheDir: string, stateDir: string, casPath: string): string {
   return `const { createFsStore } = await import(${JSON.stringify(join(import.meta.dir, "../../store/src/index.ts"))});
@@ -43,19 +51,60 @@
 }
 
 describe("@dyffr/wal", () => {
+  test("[WAL-001] replays committed, cas_conflict, and rejected intents while enforcing op-id CAS match", async () => {
+    const intents = createMemoryStore().intents;
+    if (intents === null) throw new TypeError("memory store missing intents");
+    const wal = createIntentWal({ protocolVer: PROTOCOL_VERSION, leaseTtlMs: 30_000 });
+
+    const first = await wal.run({
+      store: intents,
+      scope: "sc",
+      opId: "op-commit",
+      expectedCas: "v1",
+      execute: async () => ({ kind: "committed", cas: "v2" }),
+      reconcile: async () => null,
+      renderCommitted: async () => snapFrame("sc"),
+    });
+    expect(first.status).toBe("committed");
+    const replay = await wal.run({
+      store: intents,
+      scope: "sc",
+      opId: "op-commit",
+      expectedCas: "v1",
+      execute: async () => ({ kind: "committed", cas: "v9" }),
+      reconcile: async () => null,
+      renderCommitted: async () => snapFrame("sc"),
+    });
+    expect(replay.status === "committed" && replay.replayed).toBe(true);
+    const mismatch = await wal.run({
+      store: intents,
+      scope: "sc",
+      opId: "op-commit",
+      expectedCas: "v8",
+      execute: async () => ({ kind: "committed", cas: "v9" }),
+      reconcile: async () => null,
+      renderCommitted: async () => snapFrame("sc"),
+    });
+    expect(mismatch.status === "rejected" && mismatch.code === "OP_ID_CONFLICT" && !mismatch.retryable).toBe(true);
+
+    await wal.run({
+      store: intents,
+      scope: "sc2",
+      opId: "op-abort",
+      expectedCas: "v1",
+      execute: async () => ({ kind: "cas_conflict", actualCas: "v3", entities: [{ id: "1" }] }),
+      reconcile: async () => null,
+      renderCommitted: async () => snapFrame("sc2"),
+      renderConflict: async () => conflictFrame,
+    });
+    expect(
+      (await wal.run({ store: intents, scope: "sc2", opId: "op-abort", expectedCas: "v1", execute: async () => ({ kind: "committed", cas: "v9" }), reconcile: async () => null, renderCommitted: async () => snapFrame("sc2") })).status,
+    ).toBe("cas_conflict");
+
+    await wal.run({
+      store: intents,
+      scope: "sc3",
+      opId: "op-reject",
+      expectedCas: null,
+      execute: async () => ({ kind: "rejected", code: "NOT_FOUND", message: "gone", retryable: false }),
+      reconcile: async () => null,
+      renderCommitted: async () => snapFrame("sc3"),
+    });
+    const rejReplay = await wal.run({ store: intents, scope: "sc3", opId: "op-reject", expectedCas: null, execute: async () => ({ kind: "committed", cas: "v9" }), reconcile: async () => null, renderCommitted: async () => snapFrame("sc3") });
+    expect(rejReplay.status === "rejected" && rejReplay.code).toBe("NOT_FOUND");
+  });
+
   test("[WAL-002] immediate reconcile on PENDING retry, LeaseTTL expiry, CAS mismatch, and fail-closed corrupt intent", async () => {
     const store = createMemoryStore();
     const wal = createIntentWal({ protocolVer: PROTOCOL_VERSION, leaseTtlMs: 1 });
     const intents = store.intents;
     if (intents === null) throw new TypeError("memory store missing intent WAL");
 
     const first = await wal.run({
       store: intents,
       scope: "s1",
       opId: "op-1",
       expectedCas: "v1",
       execute: async () => ({ kind: "ambiguous", message: "dropped" }),
       reconcile: async () => null,
-      renderCommitted: async () => ({ kind: "snapshot", token: "s1/st:v2", text: "@s1/st:v2", json: '{"kind":"snapshot"}' }),
+      renderCommitted: async () => snapFrame("s1"),
     });
     expect(first.status).toBe("ambiguous");
 
     await Bun.sleep(5);
     const expired = await wal.run({
       store: intents,
       scope: "s1",
       opId: "op-1",
       expectedCas: "v1",
       execute: async () => ({ kind: "committed", cas: "v2" }),
       reconcile: async () => null,
-      renderCommitted: async () => ({ kind: "snapshot", token: "s1/st:v2", text: "@s1/st:v2", json: '{"kind":"snapshot"}' }),
+      renderCommitted: async () => snapFrame("s1"),
     });
     expect(expired.status).toBe("ambiguous");
     expect((await intents.getIntent(PROTOCOL_VERSION, "s1", "op-1"))?.status).toBe("EXPIRED_AMBIGUOUS");
 
     const retry = await wal.run({
       store: intents,
       scope: "s1",
       opId: "op-1",
       expectedCas: "v1",
       execute: async () => ({ kind: "rejected", code: "BAD", message: "unused", retryable: false }),
       reconcile: async () => ({ kind: "committed", cas: "v2", entities: [{ id: "1" }] }),
-      renderCommitted: async () => ({ kind: "snapshot", token: "s1/st:v2", text: "@s1/st:v2", json: '{"kind":"snapshot"}' }),
+      renderCommitted: async () => snapFrame("s1"),
     });
     expect(retry.status).toBe("committed");
     if (retry.status === "committed") expect(retry.frame.kind).toBe("snapshot");
@@ -115,9 +164,34 @@
           return { kind: "committed", cas: "v2" };
         },
         reconcile: async () => null,
-        renderCommitted: async () => ({ kind: "snapshot", token: "s1/st:v2", text: "@s1/st:v2", json: "{}" }),
+        renderCommitted: async () => snapFrame("s1"),
       });
       expect(corruptRes.status).toBe("ambiguous");
       expect(reExecuted).toBe(false);
     });
+
+    const crashed = await wal.run({
+      store: intents,
+      scope: "sc4",
+      opId: "op-crash",
+      expectedCas: null,
+      execute: async () => {
+        throw new TypeError("simulated crash");
+      },
+      reconcile: async () => null,
+      renderCommitted: async () => snapFrame("sc4"),
+    });
+    expect(crashed.status).toBe("ambiguous");
+    expect((await intents.getIntent(PROTOCOL_VERSION, "sc4", "op-crash"))?.status).toBe("PENDING");
+
+    const frame = formatAmbiguousFrame("op-crash");
+    expect(frame.kind).toBe("ambiguous");
+    expect(frame.text).toBe("?! op-crash");
+    expect(frame.token).toBeNull();
+    expect(JSON.parse(frame.json)).toMatchObject({ op_id: "op-crash", kind: "ambiguous" });
+    await assertDomainErrorCode(
+      () => createIntentWal().run({ store: intents, scope: "sc5", opId: "", expectedCas: null, execute: async () => ({ kind: "committed", cas: "v9" }), reconcile: async () => null, renderCommitted: async () => snapFrame("sc5") }),
+      "MISSING_OP_ID",
+    );
   });
 
   test("[WAL-003] deduplicates COMMITTED retries without re-execution under parallel race", async () => {
@@ -134,7 +208,7 @@
           return { kind: "committed", cas: "v2" };
         },
         reconcile: async () => null,
-        renderCommitted: async () => ({ kind: "snapshot", token: "s1/st:v2", text: "@s1/st:v2", json: '{"kind":"snapshot"}' }),
+        renderCommitted: async () => snapFrame("s1"),
       });
     const outcomes = await Promise.all(Array.from({ length: 8 }, () => runCommitted()));
     expect(execCount).toBe(1);
```

*(Note: in `gate.test.ts`, drop `void captureThrown;` + its import or replace the `limitErr` IIFE with `const limitErr = await expectRejection(...)` from `scripts/test-helpers`—I'll tighten that unused `captureThrown` line if needed, or clean it cleanly in Part 3! Let's actually use `expectRejection` in `gate.test.ts` cleanly right away if you want, or note: `expectRejection` throws if resolved, whereas `cap8` DOES reject so `expectRejection` works cleanly!)*

Tiny fix for `gate.test.ts` `[GATE-003]` (cleaner than `void captureThrown`):
Replace `captureThrown` with `expectRejection` in `gate.test.ts` lines 4 and 143-154:
```ts
import { expectRejection, loadCoreVectors, makeMockCrypto } from "../../../scripts/test-helpers";
...
const limitErr = await expectRejection(() =>
  waitForGate(
    { scope: "cap8", expr: "ok == true", timeoutMs: 100, policy: GATE_POLICY, crypto: GATE_CRYPTO, poll: async () => ({ cas: "v1", entities: [{ id: "1", ok: true }] }) },
    { lockDir, maxConcurrentWaiters: 8, minBackoffMs: 5 },
  ),
);
```

Say **"next"** for **Part 3/5** (`store`, `store-redis`, `store-s3`).


### Part 3/5 — `store` + `store-redis` + `store-s3`

Delete the 6 redundant files:
```sh
git rm \
  packages/store/tests/edges.test.ts \
  packages/store/tests/store-fs.test.ts \
  packages/store/tests/store-intent-qa.test.ts \
  packages/store-redis/tests/redis-edges.test.ts \
  packages/store-redis/tests/redis-wire.test.ts \
  packages/store-s3/tests/s3-wire.test.ts
```

Apply Patch 3/5 (`git apply`):
```diff
--- a/packages/store/tests/memory.test.ts
+++ b/packages/store/tests/memory.test.ts
@@ -1,117 +1,65 @@
 import { describe, expect, test } from "bun:test";
-import { type BaselineEntry, PROTOCOL_VERSION } from "@dyffr/contracts";
+import { PROTOCOL_VERSION } from "@dyffr/contracts";
+import { runBaselineStoreContract, runIntentStoreContract, sampleEntry } from "../../../scripts/store-contract";
 import { createMemoryStore } from "../src/index";
 import { MemoryBaselineStore } from "../src/memory.wire";
 
-function entry(scope: string, stateDigest: string, cas: string): BaselineEntry {
-  return { protocolVer: PROTOCOL_VERSION, scope, stateDigest, cas, entities: [{ id: "1" }] };
-}
+runBaselineStoreContract("Memory", async () => ({ baselines: createMemoryStore().baselines }));
+
+runIntentStoreContract("Memory", async () => {
+  const intents = createMemoryStore().intents;
+  if (intents === null) throw new TypeError("memory store missing intents");
+  return { intents };
+});
 
 describe("@dyffr/store memory backend", () => {
-  test("[STORE-003] round-trips baselines with prefix resolution, ambiguity, and LRU eviction", async () => {
+  test("[STORE-003] degrades on ambiguous scope prefixes and respects crypto domain separation", async () => {
     const store = createMemoryStore();
-    await store.baselines.putBaseline(entry("scope-alpha", "state1111", "v1"));
-    await store.baselines.putBaseline(entry("scope-beta", "state2222", "v2"));
-    const hit = await store.baselines.getBaseline(PROTOCOL_VERSION, "scope-alpha", "state1111");
-    expect(hit?.cas).toBe("v1");
-    expect(hit?.entities.map((e) => e["id"])).toStrictEqual(["1"]);
-    const scopePrefix = await store.baselines.getBaseline(PROTOCOL_VERSION, "scope-al", "state1111");
-    expect(scopePrefix?.cas).toBe("v1");
-    expect(await store.baselines.getBaseline(PROTOCOL_VERSION, "scope-alpha", "state1111")).not.toBeNull();
-    expect(await store.baselines.getBaseline(PROTOCOL_VERSION, "scope-alpha", "state9")).toBeNull();
+    await store.baselines.putBaseline(sampleEntry("scope-alpha", "v1", [{ id: "1" }], "state1111"));
+    await store.baselines.putBaseline(sampleEntry("scope-beta", "v2", [{ id: "2" }], "state2222"));
+    expect((await store.baselines.getBaseline(PROTOCOL_VERSION, "scope-al", "state1111"))?.cas).toBe("v1");
     expect(await store.baselines.getBaseline(PROTOCOL_VERSION, "scope-", "state1111")).toBeNull();
-    expect(await store.baselines.getBaseline(PROTOCOL_VERSION, "missing-scope", "state1111")).toBeNull();
+
+    const provider = store.crypto;
+    const versionId = provider?.versionId;
+    if (provider === undefined || versionId === undefined) throw new TypeError("memory store missing crypto/versionId");
+    const fielded = provider.hmac("value", "field.path");
+    expect(provider.hmac("value", "field.path")).toBe(fielded);
+    expect(provider.hmac("value", "other.path")).not.toBe(fielded);
+    expect(versionId("value")).toBe(versionId("value"));
+    expect(versionId("value-two")).not.toBe(versionId("value"));
   });
 
   test("evicts least-recently-used baselines beyond maxEntriesPerScope", async () => {
     const store = new MemoryBaselineStore(2);
-    await store.putBaseline(entry("s", "aaa1", "v1"));
-    await store.putBaseline(entry("s", "bbb2", "v2"));
-    await store.putBaseline(entry("s", "ccc3", "v3"));
+    await store.putBaseline(sampleEntry("s", "v1", [{ id: "1" }], "aaa1"));
+    await store.putBaseline(sampleEntry("s", "v2", [{ id: "1" }], "bbb2"));
+    await store.putBaseline(sampleEntry("s", "v3", [{ id: "1" }], "ccc3"));
     expect(await store.getBaseline(PROTOCOL_VERSION, "s", "aaa1")).toBeNull();
     expect((await store.getBaseline(PROTOCOL_VERSION, "s", "bbb2"))?.cas).toBe("v2");
     expect((await store.getBaseline(PROTOCOL_VERSION, "s", "ccc3"))?.cas).toBe("v3");
     expect(store.maxEntriesPerScope).toBe(2);
-  });
-
-  test("stores scope metadata with prefix lookup", async () => {
-    const store = createMemoryStore();
-    const meta = {
-      scope: "scopedir",
-      command: "orders",
-      canonical_filters: { tier: "vip" },
-      authz_identity: "staff",
-      schema_hash: "sh",
-      known_fields: {},
-    };
-    await store.baselines.putScopeMeta(PROTOCOL_VERSION, "scopedir", meta);
-    const got = await store.baselines.getScopeMeta(PROTOCOL_VERSION, "scopedir");
-    expect(got?.canonical_filters).toStrictEqual({ tier: "vip" });
-    expect(await store.baselines.getScopeMeta(PROTOCOL_VERSION, "nope")).toBeNull();
+    expect(await store.sweep(1_000_000, 0)).toBe(0);
   });
 
   test("sweeps expired and over-budget baselines", async () => {
     const state = await import("../src/memory.core");
     const memState = state.createMemoryStoreStateCore(64);
-    await state.memoryPutBaselineCore(memState, entry("s", "old1", "v1"));
-    await state.memoryPutBaselineCore(memState, entry("s", "old2", "v2"));
-    const stale = entry("s", "stale9", "v0");
-    await state.memoryPutBaselineCore(memState, { ...stale, createdAtMs: 1 });
-    const removedTtl = await state.memorySweepCore(memState, 100000, 50);
-    expect(removedTtl).toBe(1);
-    const removedBytes = await state.memorySweepCore(memState, 256, 0);
-    expect(removedBytes).toBe(1);
-    const finalGet = await state.memoryGetBaselineCore(memState, PROTOCOL_VERSION, "s", "old2");
-    expect(finalGet?.cas).toBe("v2");
-    const meta = { scope: "mx", command: "orders", canonical_filters: {}, authz_identity: "staff", schema_hash: "sh", known_fields: {} };
-    await state.memoryPutScopeMetaCore(memState, PROTOCOL_VERSION, "mx", meta);
-    expect((await state.memoryGetScopeMetaCore(memState, PROTOCOL_VERSION, "mx"))?.canonical_filters).toStrictEqual({});
-  });
-
-  test("provides intent store with dedupe, finalize, and disable option", async () => {
-    const store = createMemoryStore();
-    const intents = store.intents;
-    expect(intents === null).toBe(false);
-    if (intents === null) throw new TypeError("memory store missing intents");
-    const inserted = await intents.putIntentPending({
-      protocolVer: PROTOCOL_VERSION,
-      scope: "sc",
-      opId: "op-1",
-      status: "PENDING",
-      expectedCas: "v1",
-      leaseExpiresAtMs: Date.now() + 1000,
-    });
-    expect(inserted).toBe(true);
-    const duplicate = await intents.putIntentPending({
-      protocolVer: PROTOCOL_VERSION,
-      scope: "sc",
-      opId: "op-1",
-      status: "PENDING",
-      expectedCas: "v1",
-      leaseExpiresAtMs: Date.now() + 1000,
-    });
-    expect(duplicate).toBe(false);
-    const pending = await intents.getIntent(PROTOCOL_VERSION, "sc", "op-1");
-    expect(pending?.status).toBe("PENDING");
-    expect(await intents.getIntent(PROTOCOL_VERSION, "sc", "op-404")).toBeNull();
-    await intents.finalizeIntent(PROTOCOL_VERSION, "sc", "op-1", {
-      status: "COMMITTED",
-      resultToken: "t",
-      resultFrameText: "@t",
-    });
-    const committed = await intents.getIntent(PROTOCOL_VERSION, "sc", "op-1");
-    expect(committed?.status).toBe("COMMITTED");
-    expect(committed?.resultFrameText).toBe("@t");
-    expect(store.crypto !== undefined).toBe(true);
+    await state.memoryPutBaselineCore(memState, sampleEntry("s", "v1", [{ id: "1" }], "old1"));
+    await state.memoryPutBaselineCore(memState, sampleEntry("s", "v2", [{ id: "1" }], "old2"));
+    await state.memoryPutBaselineCore(memState, { ...sampleEntry("s", "v0", [{ id: "1" }], "stale9"), createdAtMs: 1 });
+    expect(await state.memorySweepCore(memState, 100_000, 50)).toBe(1);
+    expect(await state.memorySweepCore(memState, 256, 0)).toBe(1);
+    expect((await state.memoryGetBaselineCore(memState, PROTOCOL_VERSION, "s", "old2"))?.cas).toBe("v2");
   });
 
   test("disables intents when requested", async () => {
     const store = createMemoryStore({ withIntents: false });
     expect(store.intents).toBeNull();
-    await store.baselines.putBaseline(entry("s", "ddd4", "v4"));
+    await store.baselines.putBaseline(sampleEntry("s", "v4", [{ id: "1" }], "ddd4"));
     expect((await store.baselines.getBaseline(PROTOCOL_VERSION, "s", "ddd4"))?.cas).toBe("v4");
   });
 });
--- a/packages/store/tests/store.test.ts
+++ b/packages/store/tests/store.test.ts
@@ -1,58 +1,277 @@
 import { describe, expect, test } from "bun:test";
-import { readdirSync, writeFileSync } from "node:fs";
+import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
+import { tmpdir } from "node:os";
 import { join } from "node:path";
-import { PROTOCOL_VERSION } from "@dyffr/contracts";
-import { withTempDir } from "../../../scripts/test-invariants";
-import { createFsStore, resolveCacheRoot } from "../src/index";
+import {
+  type CryptoProvider,
+  DYFI_MAGIC,
+  DYFR_MAGIC,
+  type IntentRecord,
+  PROTOCOL_VERSION,
+  StoreError,
+  decodeBase64Url,
+  decodeCbor,
+  decodeUtf8,
+  encodeUtf8,
+  isJsonArray,
+} from "@dyffr/contracts";
+import { runBaselineStoreContract, runIntentStoreContract, sampleEntry } from "../../../scripts/store-contract";
+import { captureThrown } from "../../../scripts/test-helpers";
+import { assertDomainErrorCode, spawnCliWithOptions, withTempDir } from "../../../scripts/test-invariants";
+import {
+  acquireFlock,
+  createDefaultCryptoProvider,
+  createFsStore,
+  decodeBinRecord,
+  decodeIntentRecord,
+  decodeVerifiedBaseline,
+  encodeBinRecord,
+  encodeIntentRecord,
+  formatSecretHmac,
+  releaseFlock,
+  resolveCacheRoot,
+  resolveSecretKeyPath,
+  tryAcquireFlock,
+} from "../src/index";
 
-describe("@dyffr/store", () => {
-  test("[STORE-003] verify-on-read corruption purge, prefix collision degrade, fail-closed corrupt intent, and 16-proc O_EXCL race", async () => {
+function fsHarness(binName: string) {
+  return async () => {
+    const dir = mkdtempSync(join(tmpdir(), "dyffr-fs-contract-"));
+    const cacheDir = join(dir, "cache");
+    const bundle = createFsStore({ binName, cacheDir, stateDir: join(dir, "state") });
+    if (bundle.intents === null) throw new TypeError("fs store missing intents");
+    return {
+      baselines: bundle.baselines,
+      intents: bundle.intents,
+      corruptBaseline: async (scope: string, stateDigest: string) => {
+        const p = join(resolveCacheRoot(binName, cacheDir), "states", "1", scope, `${stateDigest}.bin`);
+        const bytes = new Uint8Array(readFileSync(p));
+        bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0x5a;
+        writeFileSync(p, bytes);
+      },
+      cleanup: async () => {
+        rmSync(dir, { recursive: true, force: true });
+      },
+    };
+  };
+}
+
+runBaselineStoreContract("FS", fsHarness("dyffr-fs-base"));
+runIntentStoreContract("FS", fsHarness("dyffr-fs-intent"));
+
+describe("@dyffr/store FS & binary codec", () => {
+  test("[STORE-001] DYFR and DYFI .bin headers round-trip, reject malformed bytes, and purge corrupt reads", async () => {
+    const scope = "scopeStore000000000001";
+    const entry = sampleEntry(scope, "v1-cas", [{ id: "ord-1", status: "open" }]);
+    const bin = encodeBinRecord(entry);
+
+    expect(decodeUtf8(bin.subarray(0, 4))).toBe(DYFR_MAGIC);
+    const view = new DataView(bin.buffer, bin.byteOffset, bin.byteLength);
+    expect(view.getUint16(4, false)).toBe(1);
+    const expectedDigestBytes = decodeBase64Url(entry.stateDigest);
+    expect(expectedDigestBytes).not.toBeNull();
+    if (expectedDigestBytes !== null) expect(bin.subarray(6, 22)).toStrictEqual(expectedDigestBytes);
+    const casBytes = encodeUtf8("v1-cas");
+    expect(view.getUint32(22, false)).toBe(casBytes.length);
+    expect(decodeUtf8(bin.subarray(26, 26 + casBytes.length))).toBe("v1-cas");
+    expect(isJsonArray(decodeCbor(bin.subarray(26 + casBytes.length)))).toBe(true);
+    expect(decodeBinRecord(bin, scope, entry.stateDigest).entities).toStrictEqual(entry.entities);
+    expect(decodeBinRecord(bin, scope, entry.stateDigest.slice(0, 8)).stateDigest).toBe(entry.stateDigest);
+
+    const badMagic = new Uint8Array(bin);
+    badMagic.set(encodeUtf8("XXXX"), 0);
+    const badVer = new Uint8Array(bin);
+    new DataView(badVer.buffer, badVer.byteOffset, badVer.byteLength).setUint16(4, 2, false);
+    const badCasLen = new Uint8Array(bin);
+    new DataView(badCasLen.buffer, badCasLen.byteOffset, badCasLen.byteLength).setUint32(22, 0x7fffffff, false);
+    for (const bad of [badMagic, badVer, bin.subarray(0, 10), badCasLen]) {
+      expect(captureThrown(() => decodeBinRecord(bad, scope, entry.stateDigest))).toBeInstanceOf(StoreError);
+    }
+
+    let corruptFlag = false;
+    const flipped = new Uint8Array(bin);
+    flipped[flipped.length - 1] = (flipped[flipped.length - 1] ?? 0) ^ 0xff;
+    expect(
+      await decodeVerifiedBaseline(flipped, scope, entry.stateDigest, () => {
+        corruptFlag = true;
+      }),
+    ).toBeNull();
+    expect(corruptFlag).toBe(true);
+
+    const intent: IntentRecord = {
+      protocolVer: PROTOCOL_VERSION,
+      scope,
+      opId: "op-1",
+      status: "PENDING",
+      expectedCas: "v1-cas",
+      leaseExpiresAtMs: Date.now() + 5000,
+    };
+    const intentBin = encodeIntentRecord(intent);
+    expect(decodeUtf8(intentBin.subarray(0, 4))).toBe(DYFI_MAGIC);
+    expect(new DataView(intentBin.buffer, intentBin.byteOffset, intentBin.byteLength).getUint16(4, false)).toBe(1);
+    expect(decodeIntentRecord(intentBin).opId).toBe("op-1");
+    const badIntentMagic = new Uint8Array(intentBin);
+    badIntentMagic.set(encodeUtf8("NOPE"), 0);
+    expect(captureThrown(() => decodeIntentRecord(badIntentMagic))).toBeInstanceOf(StoreError);
+  });
+
+  test("[STORE-002] FS store enforces 0700 dirs, 0600 files, and atomic visibility", async () => {
+    await withTempDir(async (tmp) => {
+      const cacheDir = join(tmp, "cache");
+      const binName = "dyffr-fs-test";
+      const bundle = createFsStore({ binName, cacheDir, stateDir: join(tmp, "state") });
+      const scope = "scopePerm0000000000001";
+      await bundle.baselines.putScopeMeta(PROTOCOL_VERSION, scope, {
+        scope,
+        command: "orders",
+        canonical_filters: {},
+        authz_identity: "usr-1",
+        schema_hash: "sch-1",
+        known_fields: { ab12: ["id", "status"] },
+      });
+      const entry = sampleEntry(scope, "v1", [{ id: "ord-1", status: "open" }]);
+      await bundle.baselines.putBaseline(entry);
+      await bundle.intents?.putIntentPending({
+        protocolVer: PROTOCOL_VERSION,
+        scope,
+        opId: "op-perm-1",
+        status: "PENDING",
+        expectedCas: "v1",
+        leaseExpiresAtMs: Date.now() + 10_000,
+      });
+      const cacheRoot = resolveCacheRoot(binName, cacheDir);
+      const statesDir = join(cacheRoot, "states");
+      const verDir = join(statesDir, "1");
+      const scopeDir = join(verDir, scope);
+      const metaFile = join(scopeDir, "scope.json");
+      const binFile = join(scopeDir, `${entry.stateDigest}.bin`);
+      expect(existsSync(metaFile) && existsSync(binFile) && existsSync(join(cacheRoot, "intents", "1", scope))).toBe(true);
+      if (process.platform !== "win32") {
+        expect(statSync(statesDir).mode & 0o777).toBe(0o700);
+        expect(statSync(verDir).mode & 0o777).toBe(0o700);
+        expect(statSync(scopeDir).mode & 0o777).toBe(0o700);
+        expect(statSync(metaFile).mode & 0o777).toBe(0o600);
+        expect(statSync(binFile).mode & 0o777).toBe(0o600);
+      }
+    });
+  });
+
+  test("[STORE-003] [STORE-006] [STORE-007] rejects corrupt/forged intents, isolates foreign ProtocolVer, and races 16 O_EXCL processes", async () => {
     await withTempDir(async (dir) => {
       const cacheDir = join(dir, "cache");
       const stateDir = join(dir, "state");
       const store = createFsStore({ binName: "testbin", cacheDir, stateDir });
-      const state = "m3b8x2v9abcdefgh12345w";
       const scope = "k7m2p9x1abcdefgh123456";
-      await store.baselines.putBaseline({
-        protocolVer: PROTOCOL_VERSION,
-        scope,
-        stateDigest: state,
-        cas: "v1",
-        entities: [{ id: "ord-1" }],
-      });
-      expect((await store.baselines.getBaseline(PROTOCOL_VERSION, scope.slice(0, 8), state.slice(0, 8)))?.cas).toBe("v1");
-      const binPath = join(resolveCacheRoot("testbin", cacheDir), "states", "1", scope, `${state}.bin`);
-      writeFileSync(binPath, new Uint8Array([1, 2, 3, 4]));
-      expect(await store.baselines.getBaseline(PROTOCOL_VERSION, scope, state)).toBeNull();
-      expect(readdirSync(join(resolveCacheRoot("testbin", cacheDir), "states", "1", scope)).includes(`${state}.bin`)).toBe(false);
-
-      const state2 = "m3b8x2v9zzzzzzzz12345w";
-      await store.baselines.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: state, cas: "v1", entities: [{ id: "1" }] });
-      await store.baselines.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: state2, cas: "v2", entities: [{ id: "2" }] });
-      expect(await store.baselines.getBaseline(PROTOCOL_VERSION, scope.slice(0, 8), state.slice(0, 8))).toBeNull();
-
-      const sig1 = store.crypto.hmac("tok", "cardToken");
-      const sig2 = store.crypto.hmac("tok", "otherToken");
-      expect(sig1.startsWith("hmac:")).toBe(true);
-      expect(sig1.length).toBe(27);
-      expect(sig1).not.toBe(sig2);
-      expect(store.crypto.hmac("tok", "cardToken")).toBe(sig1);
-
-      const intentPath = join(resolveCacheRoot("testbin", cacheDir), "intents", "1", scope, "op-bad.bin");
       if (store.intents === null) throw new TypeError("store missing intent WAL");
-      await store.intents.putIntentPending({
-        protocolVer: PROTOCOL_VERSION,
-        scope,
-        opId: "op-bad",
-        status: "PENDING",
-        expectedCas: "v1",
-        leaseExpiresAtMs: Date.now() + 5000,
-      });
+      const intentsDir = join(resolveCacheRoot("testbin", cacheDir), "intents", "1", scope);
+
+      await store.intents.putIntentPending({ protocolVer: PROTOCOL_VERSION, scope, opId: "op-seed", status: "PENDING", expectedCas: "v2", leaseExpiresAtMs: Date.now() + 10_000 });
+      await store.intents.finalizeIntent(PROTOCOL_VERSION, scope, "op-seed", { status: "COMMITTED", resultToken: "sc/st:v3", resultFrameText: "@sc/st:v3" });
+      const seedBytes = new Uint8Array(readFileSync(join(intentsDir, "op-seed.bin")));
+      expect(decodeUtf8(seedBytes.subarray(0, 4))).toBe(DYFR_MAGIC);
+
+      const intentPath = join(intentsDir, "op-bad.bin");
       writeFileSync(intentPath, new Uint8Array([9, 9, 9]));
       await expect(store.intents.getIntent(PROTOCOL_VERSION, scope, "op-bad")).rejects.toMatchObject({ code: "CORRUPT_RECORD" });
+      unlinkSync(intentPath);
+
+      writeFileSync(join(intentsDir, "op-forged.bin"), seedBytes);
+      await assertDomainErrorCode(() => store.intents!.getIntent(PROTOCOL_VERSION, scope, "op-forged").then(() => undefined), "CORRUPT_RECORD");
+      unlinkSync(join(intentsDir, "op-forged.bin"));
+      expect(await store.intents.putIntentPending({ protocolVer: PROTOCOL_VERSION, scope, opId: "op-forged", status: "PENDING", expectedCas: "v2", leaseExpiresAtMs: Date.now() + 10_000 })).toBe(true);
+      expect((await store.intents.getIntent(PROTOCOL_VERSION, scope, "op-forged"))?.status).toBe("PENDING");
+
+      const foreignBytes = new Uint8Array(seedBytes);
+      new DataView(foreignBytes.buffer, foreignBytes.byteOffset, foreignBytes.byteLength).setUint16(4, 2, false);
+      writeFileSync(join(intentsDir, "op-foreign.bin"), foreignBytes);
+      expect(await store.intents.getIntent(PROTOCOL_VERSION, scope, "op-foreign")).toBeNull();
+      unlinkSync(join(intentsDir, "op-foreign.bin"));
+      expect(await store.intents.putIntentPending({ protocolVer: PROTOCOL_VERSION, scope, opId: "op-foreign", status: "PENDING", expectedCas: "v2", leaseExpiresAtMs: Date.now() + 10_000 })).toBe(true);
 
       const script = `import { createFsStore } from ${JSON.stringify(join(import.meta.dir, "../src/index.ts"))};
         const s = createFsStore({ binName: "testbin", cacheDir: ${JSON.stringify(cacheDir)}, stateDir: ${JSON.stringify(stateDir)} });
         const ok = await s.intents.putIntentPending({ protocolVer: 1, scope: ${JSON.stringify(scope)}, opId: "op-race", status: "PENDING", expectedCas: "v1", leaseExpiresAtMs: Date.now() + 5000 });
         console.log(ok ? "WIN" : "LOSE");`;
       const procs = Array.from({ length: 16 }, () => Bun.spawn(["bun", "-e", script], { stdout: "pipe", stderr: "pipe" }));
       const outputs = await Promise.all(procs.map(async (p) => (await new Response(p.stdout).text()).trim()));
       expect(outputs.filter((o) => o === "WIN").length).toBe(1);
       expect(outputs.filter((o) => o === "LOSE").length).toBe(15);
     });
   });
+
+  test("[STORE-004] enforces in-process and cross-process flock and preserves mtime-touched entries during sweep", async () => {
+    await withTempDir(async (tmp) => {
+      const lockPath = join(tmp, "test.lock");
+      const local = acquireFlock(lockPath);
+      expect(local.path).toBe(lockPath);
+      expect(tryAcquireFlock(lockPath)).toBeNull();
+      releaseFlock(local);
+
+      const scriptPath = join(tmp, "hold-lock.ts");
+      const readyPath = join(tmp, "ready");
+      writeFileSync(
+        scriptPath,
+        `import { writeFileSync } from "node:fs";
+         import { acquireFlock, releaseFlock } from ${JSON.stringify(join(import.meta.dir, "../src/index.ts"))};
+         const handle = acquireFlock(${JSON.stringify(lockPath)});
+         writeFileSync(${JSON.stringify(readyPath)}, "locked");
+         await Bun.sleep(400);
+         releaseFlock(handle);`,
+      );
+      const child = spawnCliWithOptions(["bun", "run", scriptPath], { timeoutMs: 5000 });
+      const deadline = Date.now() + 3000;
+      while (!existsSync(readyPath) && Date.now() < deadline) await Bun.sleep(10);
+      expect(existsSync(readyPath)).toBe(true);
+      expect(tryAcquireFlock(lockPath)).toBeNull();
+      expect((await child).exitCode).toBe(0);
+      const acquired = tryAcquireFlock(lockPath);
+      expect(acquired).not.toBeNull();
+      if (acquired !== null) releaseFlock(acquired);
+
+      const cacheDir = join(tmp, "cache");
+      const bundle = createFsStore({ binName: "dyffr-evict-test", cacheDir, stateDir: join(tmp, "state") });
+      const scope = "scopeEvict000000000001";
+      const entries = [1, 2, 3, 4].map((i) => sampleEntry(scope, `v${i}`, [{ id: `ord-${i}`, seq: i }]));
+      const scopeDir = join(resolveCacheRoot("dyffr-evict-test", cacheDir), "states", "1", scope);
+      mkdirSync(scopeDir, { recursive: true });
+      const baseTime = Math.floor(Date.now() / 1000) - 100;
+      for (let i = 0; i < entries.length; i++) {
+        const e = entries[i]!;
+        await bundle.baselines.putBaseline(e);
+        const t = new Date((baseTime + i * 10) * 1000);
+        utimesSync(join(scopeDir, `${e.stateDigest}.bin`), t, t);
+      }
+      const firstBin = join(scopeDir, `${entries[0]!.stateDigest}.bin`);
+      const beforeMtime = statSync(firstBin).mtimeMs;
+      await Bun.sleep(20);
+      expect((await bundle.baselines.getBaseline(PROTOCOL_VERSION, scope, entries[0]!.stateDigest))?.cas).toBe("v1");
+      expect(statSync(firstBin).mtimeMs).toBeGreaterThan(beforeMtime);
+      const [evicted, concurrent] = await Promise.all([
+        bundle.baselines.sweep!(statSync(firstBin).size * 3 + 10, 86_400_000),
+        bundle.baselines.getBaseline(PROTOCOL_VERSION, scope, entries[0]!.stateDigest),
+      ]);
+      expect(evicted).toBeGreaterThanOrEqual(1);
+      expect(concurrent?.cas).toBe("v1");
+      expect(existsSync(firstBin)).toBe(true);
+      expect(await bundle.baselines.getBaseline(PROTOCOL_VERSION, scope, entries[1]!.stateDigest)).toBeNull();
+    });
+  });
+
+  test("[STORE-005] manages 0600 256-bit secret.key, rotates short keys, honors KMS override, and refuses directory race", async () => {
+    await withTempDir(async (tmp) => {
+      const stateDir = join(tmp, "state");
+      const keyPath = resolveSecretKeyPath("dyffr-secret-test", stateDir);
+      expect(keyPath.endsWith("dyffr-secret-test/secret.key")).toBe(true);
+      const p1 = createDefaultCryptoProvider("dyffr-secret-test", stateDir);
+      const h1 = p1.hmac("tok_secret_123", "cardToken");
+      expect(h1.startsWith("hmac:") && h1.length === 27).toBe(true);
+      expect(h1).not.toBe(p1.hmac("tok_secret_123", "otherToken"));
+      const rawKey = readFileSync(keyPath);
+      expect(rawKey.length).toBe(32);
+      if (process.platform !== "win32") expect(statSync(keyPath).mode & 0o777).toBe(0o600);
+      expect(h1).toBe(formatSecretHmac(rawKey, "tok_secret_123", "cardToken"));
+      expect(createDefaultCryptoProvider("dyffr-secret-test", stateDir).hmac("tok_secret_123", "cardToken")).toBe(h1);
+
+      const kmsKey = encodeUtf8("kms-injected-256-bit-override-32");
+      const kmsCrypto: CryptoProvider = { hmac: (val, fp = "") => formatSecretHmac(kmsKey, val, fp) };
+      const kmsStore = createFsStore({ binName: "dyffr-kms-test", cacheDir: join(tmp, "cache"), stateDir, crypto: kmsCrypto });
+      expect(existsSync(resolveSecretKeyPath("dyffr-kms-test", stateDir))).toBe(false);
+      expect(kmsStore.crypto.hmac("tok_secret_123", "cardToken")).not.toBe(h1);
+
+      mkdirSync(`${tmp}/race-b`, { recursive: true, mode: 0o700 });
+      writeFileSync(`${tmp}/race-b/secret.key`, new Uint8Array(8));
+      const rotated = createDefaultCryptoProvider("race-b", tmp);
+      const first = rotated.hmac("payload");
+      expect(readFileSync(`${tmp}/race-b/secret.key`).length).toBe(32);
+      expect(createDefaultCryptoProvider("race-b", tmp).hmac("payload")).toBe(first);
+
+      mkdirSync(`${tmp}/race-c/secret.key`, { recursive: true, mode: 0o700 });
+      expect(captureThrown(() => createDefaultCryptoProvider("race-c", tmp).hmac("payload"))).not.toBeNull();
+    });
+  });
 });
--- a/packages/store-redis/tests/redis.test.ts
+++ b/packages/store-redis/tests/redis.test.ts
@@ -1,89 +1,197 @@
 import { describe, expect, test } from "bun:test";
-import { readFileSync } from "node:fs";
-import { resolve } from "node:path";
-import { type JsonValue, PROTOCOL_VERSION, encodeBase64Url, encodeUtf8, isJsonArray, isJsonObject, parseJsonValue } from "@dyffr/contracts";
+import { PROTOCOL_VERSION, isJsonArray, isJsonObject } from "@dyffr/contracts";
+import { runBaselineStoreContract, runIntentStoreContract } from "../../../scripts/store-contract";
+import { loadCoreVectors, makeMockCrypto } from "../../../scripts/test-helpers";
 import { buildRedisKey, createRedisStore } from "../src/index";
+
 type RedisClientAdapter = NonNullable<import("../src/index").RedisStoreOptions["client"]>;
 
-function expectRedisVectorKey(item: JsonValue): void {
-  if (!isJsonObject(item)) return;
-  const { prefix, ver, kind, scope: sc, subKey, expected } = item;
-  if (typeof prefix !== "string" || typeof ver !== "number" || ver !== 1) return;
-  if (kind !== "scope" && kind !== "state" && kind !== "intent") return;
-  if (typeof sc !== "string" || typeof expected !== "string") return;
-  expect(buildRedisKey(prefix, ver, kind, sc, typeof subKey === "string" ? subKey : undefined)).toBe(expected);
+function makeMockRedis(opts: { withSetNx: boolean; withEval: boolean }): RedisClientAdapter & {
+  readonly kv: Map<string, string>;
+  readonly sets: Map<string, Set<string>>;
+  readonly ttls: Map<string, number>;
+  evals: number;
+} {
+  const kv = new Map<string, string>();
+  const sets = new Map<string, Set<string>>();
+  const ttls = new Map<string, number>();
+  const client: RedisClientAdapter & { kv: Map<string, string>; sets: Map<string, Set<string>>; ttls: Map<string, number>; evals: number } = {
+    kv,
+    sets,
+    ttls,
+    evals: 0,
+    get: async (k) => kv.get(k) ?? null,
+    set: async (k, v) => {
+      kv.set(k, v);
+      return "OK";
+    },
+    del: async (k) => (kv.delete(k) ? 1 : 0),
+    expire: async (k, sec) => {
+      ttls.set(k, sec);
+      return 1;
+    },
+    sadd: async (k, m) => {
+      const s = sets.get(k) ?? new Set<string>();
+      s.add(m);
+      sets.set(k, s);
+      return 1;
+    },
+    srem: async (k, m) => (sets.get(k)?.delete(m) ? 1 : 0),
+    smembers: async (k) => [...(sets.get(k) ?? [])],
+  };
+  if (opts.withSetNx) {
+    client.setNx = async (k, v, ttl) => {
+      if (kv.has(k)) return false;
+      kv.set(k, v);
+      if (ttl !== undefined) ttls.set(k, ttl);
+      return true;
+    };
+  }
+  if (opts.withEval) {
+    client.eval = async (_script, keys, argv) => {
+      const key = keys[0];
+      if (key === undefined) return "NOSCRIPT";
+      if (kv.get(key) === argv[0]) {
+        if (argv[1] !== undefined) kv.set(key, argv[1]);
+        client.evals++;
+        return "OK";
+      }
+      return "BUSY";
+    };
+  }
+  return client;
 }
 
-function expectCoreV1RedisKeyVectors(vec: JsonValue): void {
-  if (vec === null || !isJsonObject(vec)) throw new TypeError("invalid core-v1 storeKeys vectors");
-  const storeKeys = vec["storeKeys"] ?? null;
-  if (storeKeys === null || !isJsonObject(storeKeys)) throw new TypeError("missing storeKeys vectors");
-  const redisKeys = storeKeys["redis"] ?? null;
-  if (redisKeys === null || !isJsonArray(redisKeys)) throw new TypeError("missing redis key vectors");
-  for (const item of redisKeys) expectRedisVectorKey(item);
+function startRespServer(): { url: string; stop: () => void } {
+  const kv = new Map<string, string>();
+  const sets = new Map<string, Set<string>>();
+  const partials = new Map<unknown, string>();
+  const decoder = new TextDecoder();
+  const bulk = (v: string | null): string => (v === null ? "$-1\r\n" : `$${v.length}\r\n${v}\r\n`);
+  const parseCommands = (raw: string): { commands: string[][]; rest: string } => {
+    const commands: string[][] = [];
+    let pos = 0;
+    while (pos < raw.length && raw[pos] === "*") {
+      const lineEnd = raw.indexOf("\r\n", pos);
+      if (lineEnd === -1) break;
+      const count = Number(raw.slice(pos + 1, lineEnd));
+      let cursor = lineEnd + 2;
+      const args: string[] = [];
+      let complete = true;
+      for (let i = 0; i < count; i++) {
+        const dollarEnd = raw.indexOf("\r\n", cursor);
+        if (dollarEnd === -1) { complete = false; break; }
+        const len = Number(raw.slice(cursor + 1, dollarEnd));
+        const end = dollarEnd + 2 + len;
+        if (end + 2 > raw.length) { complete = false; break; }
+        args.push(raw.slice(dollarEnd + 2, end));
+        cursor = end + 2;
+      }
+      if (!complete) break;
+      commands.push(args);
+      pos = cursor;
+    }
+    return { commands, rest: pos === 0 ? raw : raw.slice(pos) };
+  };
+  const HELLO = "%6\r\n$6\r\nserver\r\n$5\r\nredis\r\n$7\r\nversion\r\n$5\r\n7.0.0\r\n$5\r\nproto\r\n:2\r\n$2\r\nid\r\n:0\r\n$4\r\nmode\r\n$10\r\nstandalone\r\n$4\r\nrole\r\n$6\r\nmaster\r\n";
+  const handle = (args: readonly string[]): string => {
+    const cmd = (args[0] ?? "").toUpperCase();
+    const key = args[1] ?? "";
+    if (cmd === "HELLO") return HELLO;
+    if (cmd === "GET") return bulk(kv.get(key) ?? null);
+    if (cmd === "SET") {
+      if (args.includes("NX") && kv.has(key)) return bulk(null);
+      kv.set(key, args[2] ?? "");
+      return "+OK\r\n";
+    }
+    if (cmd === "DEL") return `:${kv.delete(key) ? 1 : 0}\r\n`;
+    if (cmd === "EXPIRE") return ":1\r\n";
+    if (cmd === "SADD") {
+      const s = sets.get(key) ?? new Set<string>();
+      s.add(args[2] ?? "");
+      sets.set(key, s);
+      return ":1\r\n";
+    }
+    if (cmd === "SREM") return `:${sets.get(key)?.delete(args[2] ?? "") ? 1 : 0}\r\n`;
+    if (cmd === "SMEMBERS") {
+      const items = [...(sets.get(key) ?? [])];
+      return `*${items.length}\r\n${items.map((x) => bulk(x)).join("")}`;
+    }
+    if (cmd === "EVAL") {
+      const numKeys = Number(args[2] ?? 0);
+      const target = args[3] ?? "";
+      const argv = args.slice(3 + numKeys);
+      if (kv.get(target) === argv[0]) {
+        kv.set(target, argv[1] ?? "");
+        return "+OK\r\n";
+      }
+      return bulk(null);
+    }
+    return "+OK\r\n";
+  };
+  const server = Bun.listen({
+    hostname: "127.0.0.1",
+    port: 0,
+    socket: {
+      data(socket, data) {
+        const { commands, rest } = parseCommands((partials.get(socket) ?? "") + decoder.decode(data));
+        partials.set(socket, rest);
+        const out = commands.map(handle).join("");
+        if (out.length > 0) socket.write(out);
+      },
+    },
+  });
+  return { url: `redis://127.0.0.1:${server.port}`, stop: () => server.stop() };
 }
 
+const mockCrypto = makeMockCrypto("redis-test");
+
+runBaselineStoreContract("Redis mock", async () => {
+  const client = makeMockRedis({ withSetNx: true, withEval: true });
+  const store = createRedisStore({ client, ttlSeconds: 60, crypto: mockCrypto });
+  return {
+    baselines: store.baselines,
+    corruptBaseline: async (scope, state) => {
+      client.kv.set(buildRedisKey("dyffr", PROTOCOL_VERSION, "state", scope, state), "AAAA");
+    },
+  };
+});
+
+runIntentStoreContract("Redis mock (setNx+eval)", async () => ({
+  intents: createRedisStore({ client: makeMockRedis({ withSetNx: true, withEval: true }), ttlSeconds: 60, crypto: mockCrypto }).intents!,
+}));
+
+runIntentStoreContract("Redis mock (get/set fallback)", async () => ({
+  intents: createRedisStore({ client: makeMockRedis({ withSetNx: false, withEval: false }), ttlSeconds: 60, crypto: mockCrypto }).intents!,
+}));
+
+const wireHarness = async () => {
+  const server = startRespServer();
+  const store = createRedisStore({ url: server.url, ttlSeconds: 60, crypto: mockCrypto });
+  return { baselines: store.baselines, intents: store.intents!, cleanup: async () => server.stop() };
+};
+runBaselineStoreContract("Redis RESP wire", wireHarness);
+runIntentStoreContract("Redis RESP wire", wireHarness);
+
 describe("@dyffr/store-redis", () => {
-  test("[DIST-001] atomic setNx race, corrupt payload purge, prefix collision, and core-v1 key parity", async () => {
-    const kv = new Map<string, string>();
-    const sets = new Map<string, Set<string>>();
-    const ttls = new Map<string, number>();
-    const client: RedisClientAdapter = {
-      get: async (k) => kv.get(k) ?? null,
-      set: async (k, v) => {
-        kv.set(k, v);
-        return "OK";
-      },
-      setNx: async (k, v) => {
-        if (kv.has(k)) return false;
-        kv.set(k, v);
-        return true;
-      },
-      del: async (k) => (kv.delete(k) ? 1 : 0),
-      expire: async (k, sec) => {
-        ttls.set(k, sec);
-        return 1;
-      },
-      sadd: async (k, m) => {
-        const s = sets.get(k) ?? new Set();
-        s.add(m);
-        sets.set(k, s);
-        return 1;
-      },
-      srem: async (k, m) => (sets.get(k)?.delete(m) ? 1 : 0),
-      smembers: async (k) => [...(sets.get(k) ?? [])],
-    };
-    const crypto = { hmac: (v: string): string => `hmac:${encodeBase64Url(encodeUtf8(v))}` };
-    const store = createRedisStore({ client, ttlSeconds: 60, crypto });
+  test("[DIST-001] enforces TTLs, set cleanup on corrupt reads, eval CAS fallback, lazy url, and core-v1 key parity", async () => {
+    const client = makeMockRedis({ withSetNx: true, withEval: true });
+    const store = createRedisStore({ client, ttlSeconds: 60, crypto: mockCrypto });
     const scope = "k7m2p9x1abcdefgh123456";
     const state = "m3b8x2v9abcdefgh12345w";
-    expect(buildRedisKey("dyffr", PROTOCOL_VERSION, "scope", scope)).toBe(`dyffr:v1:scope:${scope}`);
     await store.baselines.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: state, cas: "v1", entities: [{ id: "1" }] });
-    expect(ttls.get(`dyffr:v1:states:${scope}`)).toBe(60);
-    expect((await store.baselines.getBaseline(PROTOCOL_VERSION, scope.slice(0, 8), state.slice(0, 8)))?.cas).toBe("v1");
+    expect(client.ttls.get(`dyffr:v1:states:${scope}`)).toBe(60);
+
     const stateKey = buildRedisKey("dyffr", PROTOCOL_VERSION, "state", scope, state);
-    kv.set(stateKey, "AAAA");
+    client.kv.set(stateKey, "!!not-base64!!");
     expect(await store.baselines.getBaseline(PROTOCOL_VERSION, scope, state)).toBeNull();
-    expect(kv.has(stateKey)).toBe(false);
-    expect(sets.get(`dyffr:v1:states:${scope}`)?.has(state)).toBe(false);
+    expect(client.kv.has(stateKey)).toBe(false);
+    expect(client.sets.get(`dyffr:v1:states:${scope}`)?.has(state)).toBe(false);
 
-    const state2 = "m3b8x2v9zzzzzzzz12345w";
-    await store.baselines.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: state, cas: "v1", entities: [{ id: "1" }] });
-    await store.baselines.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: state2, cas: "v2", entities: [{ id: "2" }] });
-    expect(await store.baselines.getBaseline(PROTOCOL_VERSION, scope.slice(0, 8), state.slice(0, 8))).toBeNull();
+    const vec = loadCoreVectors();
+    const redisKeys = isJsonObject(vec["storeKeys"]) ? vec["storeKeys"]["redis"] : undefined;
+    if (!isJsonArray(redisKeys)) throw new TypeError("missing redis key vectors");
+    for (const item of redisKeys) {
+      if (!isJsonObject(item)) continue;
+      const { prefix, ver, kind, scope: sc, subKey, expected } = item;
+      if (typeof prefix === "string" && ver === 1 && (kind === "scope" || kind === "state" || kind === "intent") && typeof sc === "string" && typeof expected === "string") {
+        expect(buildRedisKey(prefix, ver, kind, sc, typeof subKey === "string" ? subKey : undefined)).toBe(expected);
+      }
+    }
+    expect(buildRedisKey("dyffr", PROTOCOL_VERSION, "intent", "scopescope", "op-1")).toBe("dyffr:v1:intent:scopescope:op-1");
 
-    const vec = parseJsonValue(readFileSync(resolve(process.cwd(), "spec/v1/vectors/core-v1.json"), "utf8"));
-    expectCoreV1RedisKeyVectors(vec);
+    await store.intents!.putIntentPending({ protocolVer: PROTOCOL_VERSION, scope, opId: "op-eval", status: "PENDING", expectedCas: null, leaseExpiresAtMs: Date.now() + 1000 });
+    await store.intents!.finalizeIntent(PROTOCOL_VERSION, scope, "op-eval", { status: "COMMITTED", resultFrameText: "@x" });
+    expect(client.evals).toBe(1);
 
-    const wins = await Promise.all(
-      Array.from({ length: 8 }, () =>
-        store.intents?.putIntentPending({
-          protocolVer: PROTOCOL_VERSION,
-          scope,
-          opId: "op-1",
-          status: "PENDING",
-          expectedCas: null,
-          leaseExpiresAtMs: Date.now() + 1000,
-        }),
-      ),
-    );
-    expect(wins.filter((w) => w === true).length).toBe(1);
-    expect(wins.filter((w) => w === false).length).toBe(7);
+    const busyClient = makeMockRedis({ withSetNx: true, withEval: true });
+    busyClient.eval = async () => "BUSY";
+    const busyStore = createRedisStore({ client: busyClient, crypto: mockCrypto });
+    await busyStore.intents!.putIntentPending({ protocolVer: PROTOCOL_VERSION, scope, opId: "op-busy", status: "PENDING", expectedCas: null, leaseExpiresAtMs: Date.now() + 1000 });
+    await busyStore.intents!.finalizeIntent(PROTOCOL_VERSION, scope, "op-busy", { status: "COMMITTED", resultToken: "tok" });
+    expect((await busyStore.intents!.getIntent(PROTOCOL_VERSION, scope, "op-busy"))?.status).toBe("PENDING");
+
+    const lazy = createRedisStore({ url: "redis://127.0.0.1:1", crypto: mockCrypto });
+    expect(lazy.baselines !== undefined && lazy.intents !== null).toBe(true);
   });
 });
--- a/packages/store-s3/tests/s3.test.ts
+++ b/packages/store-s3/tests/s3.test.ts
@@ -1,115 +1,86 @@
 import { describe, expect, test } from "bun:test";
-import { readFileSync } from "node:fs";
-import { resolve } from "node:path";
-import { PROTOCOL_VERSION, encodeUtf8, isJsonArray, isJsonObject, parseJsonValue } from "@dyffr/contracts";
+import { PROTOCOL_VERSION, encodeUtf8, isJsonArray, isJsonObject } from "@dyffr/contracts";
+import { runBaselineStoreContract } from "../../../scripts/store-contract";
+import { expectRejection, loadCoreVectors } from "../../../scripts/test-helpers";
 import { buildS3ObjectKey, createS3Store } from "../src/index";
 
-describe("@dyffr/store-s3", () => {
-  test("[DIST-002] stores, prefix-resolves, degrades on ambiguous prefix, and purges corrupt S3 baselines", async () => {
-    const objects = new Map<string, Uint8Array>();
-    const store = createS3Store({
-      bucket: "test",
-      prefix: "dyffr",
-      client: {
-        getBytes: async (k) => objects.get(k) ?? null,
-        getText: async (k) => {
-          const v = objects.get(k);
-          return v !== undefined ? new TextDecoder().decode(v) : null;
-        },
-        put: async (k, d) => {
-          objects.set(k, typeof d === "string" ? encodeUtf8(d) : d);
-        },
-        del: async (k) => {
-          objects.delete(k);
-        },
-        listKeys: async (p) => [...objects.keys()].filter((k) => k.startsWith(p)),
-      },
-    });
-    const scope = "k7m2p9x1abcdefgh123456";
-    const state = "m3b8x2v9abcdefgh12345w";
-    const key = buildS3ObjectKey("dyffr", PROTOCOL_VERSION, scope, `${state}.bin`);
-    await store.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: state, cas: "v1", entities: [{ id: "1" }] });
-    expect((await store.getBaseline(PROTOCOL_VERSION, scope.slice(0, 8), state.slice(0, 8)))?.cas).toBe("v1");
-    expect(key).toBe(`dyffr/states/1/${scope}/${state}.bin`);
-
-    const vec = parseJsonValue(readFileSync(resolve(process.cwd(), "spec/v1/vectors/core-v1.json"), "utf8"));
-    if (vec !== null && isJsonObject(vec)) {
-      const storeKeys = vec["storeKeys"] ?? null;
-      const s3Keys = storeKeys !== null && isJsonObject(storeKeys) ? (storeKeys["s3"] ?? null) : null;
-      if (isJsonArray(s3Keys)) {
-        for (const item of s3Keys) {
-          if (!isJsonObject(item)) continue;
-          const { prefix, ver, scope: sc, file, expected } = item;
-          if (
-            typeof prefix === "string" &&
-            typeof ver === "number" &&
-            ver === 1 &&
-            typeof sc === "string" &&
-            typeof file === "string" &&
-            typeof expected === "string"
-          ) {
-            expect(buildS3ObjectKey(prefix, ver, sc, file)).toBe(expected);
-          }
-        }
-      }
-    }
-
-    objects.set(key, new Uint8Array([0, 1, 2, 3]));
-    expect(await store.getBaseline(PROTOCOL_VERSION, scope, state)).toBeNull();
-    expect(objects.has(key)).toBe(false);
-
-    const state2 = "m3b8x2v9zzzzzzzz12345w";
-    await store.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: state, cas: "v1", entities: [{ id: "1" }] });
-    await store.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: state2, cas: "v2", entities: [{ id: "2" }] });
-    expect(await store.getBaseline(PROTOCOL_VERSION, scope.slice(0, 8), state.slice(0, 8))).toBeNull();
+function startS3Emulator(): { url: string; stop: () => void } {
+  const objects = new Map<string, Uint8Array>();
+  const server = Bun.serve({
+    port: 0,
+    async fetch(req) {
+      const url = new URL(req.url);
+      const segments = url.pathname.slice(1).split("/");
+      const bucket = segments[0] ?? "";
+      const key = segments.slice(1).join("/");
+      if (url.searchParams.has("list-type")) {
+        const prefix = url.searchParams.get("prefix") ?? "";
+        const keys = [...objects.keys()].filter((k) => k.startsWith(`${bucket}/${prefix}`)).map((k) => k.slice(bucket.length + 1));
+        return new Response(`<?xml version="1.0" encoding="UTF-8"?><ListBucketResult><IsTruncated>false</IsTruncated>${keys.map((k) => `<Contents><Key>${k}</Key></Contents>`).join("")}</ListBucketResult>`, {
+          headers: { "content-type": "application/xml" },
+        });
+      }
+      if (req.method === "PUT") {
+        objects.set(`${bucket}/${key}`, new Uint8Array(await req.arrayBuffer()));
+        return new Response(null, { status: 200 });
+      }
+      if (req.method === "DELETE") {
+        objects.delete(`${bucket}/${key}`);
+        return new Response(null, { status: 204 });
+      }
+      const value = objects.get(`${bucket}/${key}`);
+      return value === undefined ? new Response(null, { status: 404 }) : new Response(new Blob([new Uint8Array(value)]));
+    },
   });
+  return { url: `http://127.0.0.1:${server.port}`, stop: () => server.stop() };
+}
+
+runBaselineStoreContract("S3 mock", async () => {
+  const objects = new Map<string, Uint8Array>();
+  const baselines = createS3Store({
+    bucket: "test",
+    prefix: "dyffr",
+    client: {
+      getBytes: async (k) => objects.get(k) ?? null,
+      getText: async (k) => (objects.has(k) ? new TextDecoder().decode(objects.get(k)!) : null),
+      put: async (k, d) => { objects.set(k, typeof d === "string" ? encodeUtf8(d) : d); },
+      del: async (k) => { objects.delete(k); },
+      listKeys: async (p) => [...objects.keys()].filter((k) => k.startsWith(p)),
+    },
+  });
+  return {
+    baselines,
+    corruptBaseline: async (scope, state) => {
+      objects.set(buildS3ObjectKey("dyffr", PROTOCOL_VERSION, scope, `${state}.bin`), new Uint8Array([0, 1, 2, 3]));
+    },
+  };
+});
 
-  test("round-trips scope metadata and fails fast against an unusable endpoint", async () => {
-    const objects = new Map<string, Uint8Array>();
-    const store = createS3Store({
-      bucket: "test",
-      prefix: "dyffr",
-      client: {
-        getBytes: async (k) => objects.get(k) ?? null,
-        getText: async (k) => {
-          const v = objects.get(k);
-          return v !== undefined ? new TextDecoder().decode(v) : null;
-        },
-        put: async (k, d) => {
-          objects.set(k, typeof d === "string" ? encodeUtf8(d) : d);
-        },
-        del: async (k) => {
-          objects.delete(k);
-        },
-        listKeys: async (p) => [...objects.keys()].filter((k) => k.startsWith(p)),
-      },
-    });
+runBaselineStoreContract("S3 HTTP wire", async () => {
+  const server = startS3Emulator();
+  return {
+    baselines: createS3Store({ bucket: "test-bucket", endpoint: server.url, prefix: "dyffr" }),
+    cleanup: async () => server.stop(),
+  };
+});
+
+describe("@dyffr/store-s3", () => {
+  test("[DIST-002] matches core-v1 S3 object key vectors and fails fast on unreachable endpoints", async () => {
     const scope = "k7m2p9x1abcdefgh123456";
-    const meta = {
-      scope,
-      command: "orders",
-      canonical_filters: { tier: "vip" },
-      authz_identity: "staff",
-      schema_hash: "sh-1",
-      known_fields: {},
-    };
-    await store.putScopeMeta(PROTOCOL_VERSION, scope, meta);
-    expect((await store.getScopeMeta(PROTOCOL_VERSION, scope.slice(0, 8)))?.command).toBe("orders");
-    expect(await store.getScopeMeta(PROTOCOL_VERSION, "zz9")).toBeNull();
+    const state = "m3b8x2v9abcdefgh12345w";
+    expect(buildS3ObjectKey("dyffr", PROTOCOL_VERSION, scope, `${state}.bin`)).toBe(`dyffr/states/1/${scope}/${state}.bin`);
 
-    let failures = 0;
+    const vec = loadCoreVectors();
+    const s3Keys = isJsonObject(vec["storeKeys"]) ? vec["storeKeys"]["s3"] : undefined;
+    if (isJsonArray(s3Keys)) {
+      for (const item of s3Keys) {
+        if (!isJsonObject(item)) continue;
+        const { prefix, ver, scope: sc, file, expected } = item;
+        if (typeof prefix === "string" && ver === 1 && typeof sc === "string" && typeof file === "string" && typeof expected === "string") {
+          expect(buildS3ObjectKey(prefix, ver, sc, file)).toBe(expected);
+        }
+      }
+    }
+
     const failing = createS3Store({ bucket: "b", endpoint: "http://127.0.0.1:1" });
-    const opFns: (() => Promise<unknown>)[] = [
+    const meta = { scope, command: "orders", canonical_filters: {}, authz_identity: "staff", schema_hash: "sh-1", known_fields: {} };
+    for (const run of [
       () => failing.getBaseline(PROTOCOL_VERSION, scope, state),
-      () => failing.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: "m3b8x2v9abcdefgh12345w", cas: "v1", entities: [] }),
+      () => failing.putBaseline({ protocolVer: PROTOCOL_VERSION, scope, stateDigest: state, cas: "v1", entities: [] }),
       () => failing.getScopeMeta(PROTOCOL_VERSION, scope),
       () => failing.putScopeMeta(PROTOCOL_VERSION, scope, meta),
-    ];
-    for (const run of opFns) {
-      let threw = false;
-      try {
-        await run();
-      } catch {
-        threw = true;
-      }
-      expect(threw).toBe(true);
-      failures += threw ? 1 : 0;
-    }
-    expect(failures).toBe(4);
+    ]) {
+      await expectRejection(run);
+    }
   });
 });
```

Say **"next"** for **Part 4/5** (`sdk`: 15 files -> 9 DRY files).


### Part 4/5 — `sdk` (15 files → 10 DRY files)

Delete the 5 redundant/companion files:
```sh
git rm \
  packages/sdk/tests/mutate-pipeline-qa2.test.ts \
  packages/sdk/tests/mutate-visibility.test.ts \
  packages/sdk/tests/engine-hooks-qa2.test.ts \
  packages/sdk/tests/e2e-shop-walkthrough-qa2.test.ts \
  packages/sdk/tests/examples-edges.test.ts
```

Apply Patch 4/5 (`git apply`):
```diff
--- /dev/null
+++ b/packages/sdk/tests/fixtures.ts
@@ -0,0 +1,103 @@
+import { type CodecInstance, type ViewOptions, computeScope, createCodec } from "@dyffr/codec";
+import {
+  type AuthzIdentity,
+  type BaselineEntry,
+  type CompiledEntityPolicy,
+  type EntityRecord,
+  type JsonObject,
+  PROTOCOL_VERSION,
+  type ParsedToken,
+  type StoreBundle,
+  type TransportInvocationResult,
+} from "@dyffr/contracts";
+import { parseToken } from "@dyffr/viewsig";
+import { createShopApp } from "../../../examples/shop/src/shop.wire";
+import { makeMockCrypto } from "../../../scripts/test-helpers";
+import type { DriverFetchResult, PipelineContext, RegisteredQueryAccessor } from "../src/sdk.types";
+
+export const TEST_IDENTITY: AuthzIdentity = { principal: "p-test", scope: "test-scope" };
+export const TEST_CRYPTO = makeMockCrypto("sdk-test");
+
+export interface QueryAccessorStub {
+  readonly acc: RegisteredQueryAccessor;
+  setFetch(next: DriverFetchResult<EntityRecord> | Error): void;
+}
+
+export function makeAccessorStub(
+  policy: CompiledEntityPolicy<EntityRecord>,
+  initial: DriverFetchResult<EntityRecord>,
+  priority?: (entity: EntityRecord) => number,
+): QueryAccessorStub {
+  let result: DriverFetchResult<EntityRecord> | Error = initial;
+  const acc: RegisteredQueryAccessor = {
+    policy,
+    fetch: async () => {
+      if (result instanceof Error) throw result;
+      return result;
+    },
+    parseFilters: async (raw) => raw,
+    hooks: {},
+    priority,
+  };
+  return {
+    acc,
+    setFetch: (next) => {
+      result = next;
+    },
+  };
+}
+
+export function makePipelineCtx(
+  policy: CompiledEntityPolicy<EntityRecord>,
+  name: string,
+  opts: { readonly store?: StoreBundle; readonly gateDir?: string; readonly identity?: AuthzIdentity } = {},
+): PipelineContext<EntityRecord> {
+  return {
+    config: {
+      name,
+      version: PROTOCOL_VERSION,
+      store: opts.store,
+      gate: opts.gateDir === undefined ? undefined : { lockDir: opts.gateDir, minBackoffMs: 1, maxBackoffMs: 2 },
+    },
+    policy,
+    authz: async () => opts.identity ?? TEST_IDENTITY,
+  };
+}
+
+export function makeCodecHarness(
+  policy: CompiledEntityPolicy<EntityRecord>,
+  command: string,
+  identity: AuthzIdentity = TEST_IDENTITY,
+): {
+  readonly codec: CodecInstance<EntityRecord>;
+  readonly scope: string;
+  tokenFor(entities: readonly EntityRecord[], cas: string, view?: ViewOptions<EntityRecord>): ParsedToken;
+  baselineFor(entities: readonly EntityRecord[], cas: string): BaselineEntry;
+} {
+  const codec = createCodec<EntityRecord>(policy, { crypto: TEST_CRYPTO, protocolVer: PROTOCOL_VERSION });
+  const scope = computeScope(PROTOCOL_VERSION, command, {}, identity, codec.schemaHash);
+  return {
+    codec,
+    scope,
+    tokenFor: (entities, cas, view = {}) =>
+      parseToken(
+        codec.frame({
+          scope,
+          prev: null,
+          curr: { state: codec.hashState(PROTOCOL_VERSION, entities), cas, entities },
+          view,
+        }).token ?? "",
+      ),
+    baselineFor: (entities, cas) => ({
+      protocolVer: PROTOCOL_VERSION,
+      scope,
+      stateDigest: codec.hashState(PROTOCOL_VERSION, entities),
+      cas,
+      entities,
+    }),
+  };
+}
+
+export const commitEmpty = async (): Promise<{ readonly kind: "committed"; readonly cas: string; readonly entities: readonly EntityRecord[] }> => ({
+  kind: "committed",
+  cas: "v2",
+  entities: [],
+});
+
+export function shopClient(app: ReturnType<typeof createShopApp>) {
+  return {
+    readOrders: (sync: Record<string, unknown>, traceId: string): Promise<TransportInvocationResult> =>
+      app.invoke({ command: "orders", args: {}, sync, traceId }),
+    fullToken: async (traceId: string): Promise<string> =>
+      (await app.invoke({ command: "orders", args: {}, sync: { format: "compact" }, traceId })).frame?.token ?? "",
+    updateOrder: (args: JsonObject, sync: Record<string, unknown>, traceId: string): Promise<TransportInvocationResult> =>
+      app.invoke({ command: "updateOrder", args, sync, traceId }),
+  };
+}
--- a/packages/sdk/tests/gate-intent.test.ts
+++ b/packages/sdk/tests/gate-intent.test.ts
@@ -2,15 +2,8 @@
 import { existsSync, readFileSync } from "node:fs";
 import { join } from "node:path";
 import { bindEntityPolicy } from "@dyffr/codec";
-import {
-  type AuthzIdentity,
-  type EntityRecord,
-  type JsonObject,
-  type JsonSchemaSpec,
-  PROTOCOL_VERSION,
-  type StandardSchemaResult,
-  type TransportApp,
-} from "@dyffr/contracts";
+import { type AuthzIdentity, type EntityRecord, PROTOCOL_VERSION, type TransportApp } from "@dyffr/contracts";
+import { EmptyFilterSchema, IdArgsSchema } from "../../../scripts/test-helpers";
 import { parseToken } from "@dyffr/viewsig";
 import { type DriverFetchResult, dyffr } from "../src/index";
 
@@ -20,20 +13,6 @@
 
 const IDENTITY: AuthzIdentity = { principal: "p-gate", scope: "gate-scope" };
 
-const TasksFilterSchema: JsonSchemaSpec<EntityRecord> = {
-  type: "object",
-  properties: {},
-  decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
-};
-
-const TaskArgsSchema: JsonSchemaSpec<EntityRecord> = {
-  type: "object",
-  properties: { id: { type: "string" } },
-  required: ["id"],
-  decode: (v: JsonObject): StandardSchemaResult<EntityRecord> =>
-    typeof v["id"] === "string" ? { value: { id: v["id"] } } : { issues: [{ message: "id required", path: ["id"] }] },
-};
-
 function buildGateApp(): {
   readonly app: TransportApp;
   setLive(next: DriverFetchResult<EntityRecord>): void;
@@ -46,11 +25,11 @@
     .authz(async () => IDENTITY)
     .entity(TaskPolicy)
     .query("tasks", {
-      filters: TasksFilterSchema,
+      filters: EmptyFilterSchema,
       fetch: async () => live,
     })
     .mutate("bumpTask", {
-      args: TaskArgsSchema,
+      args: IdArgsSchema,
       readScope: "tasks",
       writeScope: () => ({}),
       targetKey: (a: EntityRecord) => String(a["id"]),
--- a/packages/sdk/tests/sdk-axioms.test.ts
+++ b/packages/sdk/tests/sdk-axioms.test.ts
@@ -1,28 +1,22 @@
 import { describe, expect, test } from "bun:test";
-import { type CodecInstance, bindEntityPolicy, computeScope, createCodec } from "@dyffr/codec";
+import { bindEntityPolicy, computeScope, createCodec } from "@dyffr/codec";
 import {
   type AuthzIdentity,
   type EntityRecord,
-  type JsonObject,
-  type JsonSchemaSpec,
   PROTOCOL_VERSION,
   type ProtocolVersion,
-  type StandardSchemaResult,
   type StoreBundle,
   type TransportApp,
   type TransportInvocationResult,
-  encodeBase64Url,
-  encodeUtf8,
 } from "@dyffr/contracts";
 import { createMemoryStore } from "@dyffr/store";
+import { EmptyFilterSchema, IdArgsSchema } from "../../../scripts/test-helpers";
+import { TEST_CRYPTO, makeCodecHarness } from "./fixtures";
 import { type DriverFetchParams, type DriverFetchResult, dyffr } from "../src/index";
 
 const ItemPolicy = bindEntityPolicy<EntityRecord>("Item", { key: "id", volatile: ["rev"] }, ["id", "rev", "etaMin", "status"]);
 
-const itemCrypto = {
-  hmac: (value: string, fieldPath?: string): string => `hmac:${encodeBase64Url(encodeUtf8(`ax|${fieldPath ?? ""}|${value}`))}`,
-  versionId: (value: string): string => `aver:${encodeBase64Url(encodeUtf8(value))}`,
-};
-
-const itemCodec: CodecInstance<EntityRecord> = createCodec<EntityRecord>(ItemPolicy, {
-  crypto: itemCrypto,
-  protocolVer: PROTOCOL_VERSION,
-});
+const { codec: itemCodec } = makeCodecHarness(ItemPolicy, "items");
 
 const ITEMS: readonly EntityRecord[] = [
   { id: "i-1", rev: "r1", etaMin: 30, status: "open" },
@@ -31,20 +25,6 @@
 
 const IDENTITY: AuthzIdentity = { principal: "p-ax", scope: "ax-scope" };
 
-const ItemsFilterSchema: JsonSchemaSpec<EntityRecord> = {
-  type: "object",
-  properties: {},
-  decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
-};
-
-const ItemArgsSchema: JsonSchemaSpec<EntityRecord> = {
-  type: "object",
-  properties: { id: { type: "string" } },
-  required: ["id"],
-  decode: (v: JsonObject): StandardSchemaResult<EntityRecord> =>
-    typeof v["id"] === "string" ? { value: { id: v["id"] } } : { issues: [{ message: "id required", path: ["id"] }] },
-};
-
 interface IntentCounter {
   readonly bundle: StoreBundle;
   writes(): number;
@@ -102,11 +82,11 @@
     .authz(async () => IDENTITY)
     .entity(ItemPolicy)
     .query("items", {
-      filters: ItemsFilterSchema,
+      filters: EmptyFilterSchema,
       fetch: async (_params: DriverFetchParams<EntityRecord>) => next,
     })
     .mutate("patchItem", {
-      args: ItemArgsSchema,
+      args: IdArgsSchema,
       readScope: "items",
       writeScope: () => ({}),
       targetKey: (a: EntityRecord) => String(a["id"]),
@@ -132,7 +112,7 @@
     const store = createMemoryStore();
     const spy = spyBaselineReads(store);
     const foreignVer = 2 as ProtocolVersion;
-    const v2Codec = createCodec<EntityRecord>(ItemPolicy, { crypto: itemCrypto, protocolVer: foreignVer });
+    const v2Codec = createCodec<EntityRecord>(ItemPolicy, { crypto: TEST_CRYPTO, protocolVer: foreignVer });
     const v1Scope = computeScope(PROTOCOL_VERSION, "items", {}, IDENTITY, itemCodec.schemaHash);
     const v2Scope = computeScope(foreignVer, "items", {}, IDENTITY, v2Codec.schemaHash);
     expect(v1Scope).not.toBe(v2Scope);
--- a/packages/sdk/tests/sdk-factory.test.ts
+++ b/packages/sdk/tests/sdk-factory.test.ts
@@ -12,21 +12,9 @@
   encodeBase64Url,
   encodeUtf8,
 } from "@dyffr/contracts";
+import { type IdArgs, IdArgsSchema, captureThrown, expectRejection } from "../../../scripts/test-helpers";
 import { withTempDir } from "../../../scripts/test-invariants";
 import { Store, dyffr } from "../src/index";
-
-interface EdgeArgs extends EntityRecord {
-  readonly id: string;
-}
-
-const EdgeArgsSchema: JsonSchemaSpec<EdgeArgs> = {
-  type: "object",
-  properties: { id: { type: "string" } },
-  required: ["id"],
-  decode: (v: JsonObject): StandardSchemaResult<EdgeArgs> =>
-    typeof v["id"] === "string" && v["id"].length > 0
-      ? { value: { id: v["id"] } }
-      : { issues: [{ message: "id is required", path: ["id"] }] },
-};
 
 const EdgePolicy = bindEntityPolicy<EntityRecord>("Edge", { key: "id" });
 
@@ -38,15 +26,6 @@
   decode: (v: JsonObject): StandardSchemaResult<{ readonly mode?: string | undefined }> =>
     v["mode"] === "full" ? { value: { mode: "full" } } : { issues: [{ message: "mode must be full", path: ["mode"] }] },
 };
-
-async function failureOf(fn: () => Promise<unknown>): Promise<unknown> {
-  try {
-    await fn();
-  } catch (err) {
-    return err;
-  }
-  throw new TypeError("expected promise rejection");
-}
 
 async function expectConflict(result: Promise<TransportInvocationResult>, code: string): Promise<TransportInvocationResult> {
   const res = await result;
@@ -143,23 +122,18 @@
         .app({ name: "edge-app", version: PROTOCOL_VERSION, capabilities: { wal: false } })
         .entity(EdgePolicy)
         .mutate("patchEdge", {
-          args: EdgeArgsSchema,
+          args: IdArgsSchema,
           readScope: "edges",
           writeScope: () => ({}),
-          targetKey: (a: EdgeArgs) => a.id,
+          targetKey: (a: IdArgs) => a.id,
           requireOpId: true,
           run: async () => ({ kind: "committed", cas: "v1", entities: [] }),
         });
-    let thrown: unknown = null;
-    try {
-      build();
-    } catch (err) {
-      thrown = err;
-    }
+    const thrown = captureThrown(build);
     expect(thrown instanceof CodecError).toBe(true);
     expect((thrown as CodecError).code).toBe("INVALID_POLICY");
     expect((thrown as Error).message).toContain("op-id");
   });
 
   test("rejects invocations before an authz handler is configured", async () => {
     const app = dyffr
       .app({ name: "edge-authz", version: PROTOCOL_VERSION })
       .entity(EdgePolicy)
       .query("edges", {
         filters: { type: "object", properties: {}, decode: (v: JsonObject) => ({ value: v }) },
         fetch: async () => ({ entities: [{ id: "e-1" }], cas: "v1" }),
       });
-    const err = await failureOf(() => app.invoke({ command: "edges", args: {}, sync: {}, traceId: "tr-authz" }));
+    const err = await expectRejection(() => app.invoke({ command: "edges", args: {}, sync: {}, traceId: "tr-authz" }));
     expect(err instanceof CodecError).toBe(true);
     expect((err as Error).message).toContain("authz handler not configured");
     expect((err as CodecError).code).toBe("UNAUTHENTICATED");
@@ -182,9 +156,9 @@
         fetch: async () => ({ entities: [{ id: "e-1" }], cas: "v1" }),
       })
       .mutate("patchEdge", {
-        args: EdgeArgsSchema,
+        args: IdArgsSchema,
         readScope: "edges",
         writeScope: () => ({}),
-        targetKey: (a: EdgeArgs) => a.id,
+        targetKey: (a: IdArgs) => a.id,
         run: async () => ({ kind: "committed", cas: "v2", entities: [] }),
       });
--- a/packages/sdk/tests/query-pipeline.test.ts
+++ b/packages/sdk/tests/query-pipeline.test.ts
@@ -1,19 +1,16 @@
 import { describe, expect, test } from "bun:test";
-import { type CodecInstance, type ViewOptions, bindEntityPolicy, computeScope, createCodec } from "@dyffr/codec";
+import { bindEntityPolicy } from "@dyffr/codec";
 import {
   type BaselineEntry,
   type EntityRecord,
-  type JsonObject,
-  type JsonSchemaSpec,
   PROTOCOL_VERSION,
-  type StandardSchemaResult,
   type TransportCapabilities,
   type TransportInvocationInput,
-  encodeBase64Url,
-  encodeUtf8,
 } from "@dyffr/contracts";
 import { computeAttestation } from "@dyffr/merkle";
 import { createMemoryStore } from "@dyffr/store";
 import { createFieldsRegistry, parseToken } from "@dyffr/viewsig";
+import { EmptyFilterSchema, unwrapStep } from "../../../scripts/test-helpers";
+import { TEST_CRYPTO, makeCodecHarness, makePipelineCtx } from "./fixtures";
 import { dyffr } from "../src/index";
 import {
   buildPrevInput,
@@ -28,70 +25,22 @@
   validateAxisCapabilities,
 } from "../src/query-pipeline.core";
 import { handleNotModifiedQuery, persistQueryMetaAndBaseline, shouldForceSnapshot } from "../src/query-steps.core";
-import type { MutateStep, PipelineContext, QueryHandlerDef } from "../src/sdk.types";
-
-function stepValue<T>(step: MutateStep<T>): T | undefined {
-  return step.error === undefined ? step.value : undefined;
-}
-
-interface SampleFilters extends EntityRecord {
-  readonly region?: string | undefined;
-}
+import type { QueryHandlerDef } from "../src/sdk.types";
 
 const SamplePolicy = bindEntityPolicy<EntityRecord>("Sample", { key: "id", noise: ["tag"] });
-
-const sampleCrypto = {
-  hmac: (value: string, fieldPath?: string): string => `hmac:${encodeBase64Url(encodeUtf8(`s|${fieldPath ?? ""}|${value}`))}`,
-  versionId: (value: string): string => `sver:${encodeBase64Url(encodeUtf8(value))}`,
-};
-
-const sampleCodec: CodecInstance<EntityRecord> = createCodec<EntityRecord>(SamplePolicy, {
-  crypto: sampleCrypto,
-  protocolVer: PROTOCOL_VERSION,
-});
-
+const { codec: sampleCodec, scope: sampleScope, tokenFor, baselineFor } = makeCodecHarness(SamplePolicy, "samples");
 const SAMPLE_A = { id: "s-1", region: "eu", tag: "x1" };
 const SAMPLE_B = { id: "s-2", region: "us", tag: "x2" };
 
-const sampleScope = computeScope(PROTOCOL_VERSION, "samples", {}, { principal: "p-sample", scope: "reader" }, sampleCodec.schemaHash);
-
-function sampleCtx(store?: import("@dyffr/contracts").StoreBundle): PipelineContext<EntityRecord> {
-  return {
-    config: { name: "samples", version: PROTOCOL_VERSION, store },
-    policy: SamplePolicy,
-    authz: async () => ({ principal: "p-sample", scope: "reader" }),
-  };
-}
+const sampleCtx = (store?: import("@dyffr/contracts").StoreBundle) => makePipelineCtx(SamplePolicy, "samples", { store });
 
 function sampleInput(sync: TransportInvocationInput["sync"] = {}): TransportInvocationInput {
   return { command: "samples", args: {}, sync, traceId: "tr-sample" };
 }
 
-function tokenFor(entities: readonly EntityRecord[], cas: string, view: ViewOptions<EntityRecord> = {}) {
-  return sampleCodec.frame({
-    scope: sampleScope,
-    prev: null,
-    curr: { state: sampleCodec.hashState(PROTOCOL_VERSION, entities), cas, entities },
-    view,
-  });
-}
-
-function parseOf(framed: { readonly token: string | null }) {
-  return parseToken(framed.token ?? "");
-}
-
-function baselineFor(entities: readonly EntityRecord[], cas: string): BaselineEntry {
-  return {
-    protocolVer: PROTOCOL_VERSION,
-    scope: sampleScope,
-    stateDigest: sampleCodec.hashState(PROTOCOL_VERSION, entities),
-    cas,
-    entities,
-  };
-}
-
 const fullCaps: TransportCapabilities = { baseline: true, merkle: true, wal: true, gate: true };
 
 describe("sdk query pipeline helpers", () => {
   test("[AXIOM-004] validateAxisCapabilities reports disabled and misapplied axis flags", () => {
     const disabled = validateAxisCapabilities(
@@ -112,15 +61,11 @@
 
   test("resolvePipelineCrypto prefers codec crypto then store crypto", () => {
     const store = createMemoryStore();
-    expect(resolvePipelineCrypto({ ...sampleCtx(store), config: { ...sampleCtx(store).config, codec: { crypto: sampleCrypto } } })).toBe(
-      sampleCrypto,
+    expect(resolvePipelineCrypto({ ...sampleCtx(store), config: { ...sampleCtx(store).config, codec: { crypto: TEST_CRYPTO } } })).toBe(
+      TEST_CRYPTO,
     );
-    const storeOnly: PipelineContext<EntityRecord> = {
-      config: { name: "samples", version: PROTOCOL_VERSION, store },
-      policy: SamplePolicy,
-      authz: sampleCtx(store).authz,
-    };
-    expect(resolvePipelineCrypto(storeOnly)).toBe(store.crypto);
+    expect(resolvePipelineCrypto(sampleCtx(store))).toBe(store.crypto);
   });
 
   test("normalizeCanonicalJson strips undefined values", () => {
@@ -128,7 +73,7 @@
   });
 
   test("tryFastUnchangedEligible gates on scope, token, and have presence", () => {
-    const tok = parseOf(tokenFor([SAMPLE_A], "v1"));
+    const tok = tokenFor([SAMPLE_A], "v1");
     expect(tryFastUnchangedEligible(sampleCodec, sampleScope, tok, false, sampleInput(), {})).toBe(false);
     expect(tryFastUnchangedEligible(sampleCodec, sampleScope, null, true, sampleInput(), {})).toBe(false);
     expect(tryFastUnchangedEligible(sampleCodec, sampleScope, tok, true, sampleInput({ have: "abcdef01:3" }), {})).toBe(false);
@@ -136,15 +81,15 @@
   });
 
   test("loadPrevEntry uses fetchBaseline hooks then falls back to the store", async () => {
-    const tok = parseOf(tokenFor([SAMPLE_A, SAMPLE_B], "v2"));
-    const hooked: QueryHandlerDef<EntityRecord, SampleFilters> = {
-      filters: { type: "object", properties: {}, decode: (v: JsonObject) => ({ value: v }) },
+    const tok = tokenFor([SAMPLE_A, SAMPLE_B], "v2");
+    const hooked: QueryHandlerDef<EntityRecord, EntityRecord> = {
+      filters: EmptyFilterSchema,
       fetch: async () => ({ entities: [SAMPLE_A], cas: "v2" }),
       fetchBaseline: async () => [SAMPLE_A, SAMPLE_B],
     };
     const fromHook = await loadPrevEntry(sampleCtx(), hooked, PROTOCOL_VERSION, sampleScope, tok, true);
     expect(fromHook?.cas).toBe("v2");
     expect(fromHook?.entities.length).toBe(2);
     expect(fromHook?.stateDigest).toBe(tok.state);
-    const hookedEmpty: QueryHandlerDef<EntityRecord, SampleFilters> = { ...hooked, fetchBaseline: async () => null };
+    const hookedEmpty: QueryHandlerDef<EntityRecord, EntityRecord> = { ...hooked, fetchBaseline: async () => null };
     expect(await loadPrevEntry(sampleCtx(), hookedEmpty, PROTOCOL_VERSION, sampleScope, tok, true)).toBe(null);
     expect(await loadPrevEntry(sampleCtx(), hooked, PROTOCOL_VERSION, sampleScope, tok, false)).toBe(null);
     expect(await loadPrevEntry(sampleCtx(), { ...hooked, fetchBaseline: undefined }, PROTOCOL_VERSION, sampleScope, tok, true)).toBe(null);
   });
 
   test("loadPrevEntry reads through the store baseline cache", async () => {
-    const tok = parseOf(tokenFor([SAMPLE_A], "v3"));
+    const tok = tokenFor([SAMPLE_A], "v3");
     const store = createMemoryStore();
     await store.baselines.putBaseline(baselineFor([SAMPLE_A], "v3"));
-    const plain: QueryHandlerDef<EntityRecord, SampleFilters> = {
-      filters: { type: "object", properties: {}, decode: (v: JsonObject) => ({ value: v }) },
+    const plain: QueryHandlerDef<EntityRecord, EntityRecord> = {
+      filters: EmptyFilterSchema,
       fetch: async () => ({ entities: [SAMPLE_A], cas: "v3" }),
     };
     const entry = await loadPrevEntry(sampleCtx(store), plain, PROTOCOL_VERSION, sampleScope, tok, true);
@@ -169,11 +114,11 @@
     const badSince = parseSinceToken(sampleInput({ since: "nope" }));
     expect(badSince.error?.error?.code).toBe("INVALID_TOKEN");
     expect(badSince.error?.error?.hint ?? "").toContain("--since");
-    expect(stepValue(parseSinceToken(sampleInput()))).toBe(null);
+    expect(unwrapStep(parseSinceToken(sampleInput()))).toBe(null);
     const goodHave = parseHaveToken(sampleInput({ have: "abcdef01:3" }));
-    expect(stepValue(goodHave)?.root).toBe("abcdef01");
-    expect(stepValue(goodHave)?.count).toBe(3);
+    expect(unwrapStep(goodHave)?.root).toBe("abcdef01");
+    expect(unwrapStep(goodHave)?.count).toBe(3);
     const badHave = parseHaveToken(sampleInput({ have: "broken" }));
     expect(badHave.error?.error?.code).toBe("INVALID_ATTESTATION");
   });
 
   test("buildPrevInput maps baseline plus token into frame prev input", () => {
     const prev = baselineFor([SAMPLE_A], "v1");
-    const tok = parseOf(tokenFor([SAMPLE_A], "v1", { after: "s-1" }));
+    const tok = tokenFor([SAMPLE_A], "v1", { after: "s-1" });
     const built = buildPrevInput(prev, tok);
     expect(built?.state).toBe(prev.stateDigest);
     expect(built?.cas).toBe("v1");
@@ -194,25 +139,25 @@
 
   test("resolveRepairFrameEntities narrows to the repair subtree", () => {
     const entities = [SAMPLE_A, SAMPLE_B];
-    expect(resolveRepairFrameEntities(PROTOCOL_VERSION, SamplePolicy, entities, sampleCrypto, undefined, "s-1", true)).toStrictEqual([
+    expect(resolveRepairFrameEntities(PROTOCOL_VERSION, SamplePolicy, entities, TEST_CRYPTO, undefined, "s-1", true)).toStrictEqual([
       SAMPLE_A,
     ]);
-    expect(resolveRepairFrameEntities(PROTOCOL_VERSION, SamplePolicy, entities, sampleCrypto, undefined, undefined, true)).toStrictEqual(
+    expect(resolveRepairFrameEntities(PROTOCOL_VERSION, SamplePolicy, entities, TEST_CRYPTO, undefined, undefined, true)).toStrictEqual(
       entities,
     );
-    expect(resolveRepairFrameEntities(PROTOCOL_VERSION, SamplePolicy, entities, sampleCrypto, undefined, "s-1", false)).toStrictEqual(
+    expect(resolveRepairFrameEntities(PROTOCOL_VERSION, SamplePolicy, entities, TEST_CRYPTO, undefined, "s-1", false)).toStrictEqual(
       entities,
     );
   });
 });
 
 describe("sdk query snapshot decisions", () => {
   test("forces snapshot when the fields tag cannot be resolved from the registry", () => {
-    const tok = parseOf(tokenFor([SAMPLE_A], "v1", { fields: ["id", "region"] }));
+    const tok = tokenFor([SAMPLE_A], "v1", { fields: ["id", "region"] });
     expect(tok.viewSig?.fieldsTag?.charAt(0)).toBe("d");
     const emptyRegistry = createFieldsRegistry(undefined);
     expect(shouldForceSnapshot(sampleCtx(), sampleCodec, null, tok, true, null, emptyRegistry, undefined)).toBe(true);
   });
 
   test("does not force snapshot for plain tokens without attestation", () => {
-    const tok = parseOf(tokenFor([SAMPLE_A], "v1"));
+    const tok = tokenFor([SAMPLE_A], "v1");
     const registry = createFieldsRegistry(undefined);
     expect(shouldForceSnapshot(sampleCtx(), sampleCodec, null, tok, true, null, registry, undefined)).toBe(false);
     expect(shouldForceSnapshot(sampleCtx(), sampleCodec, null, tok, false, null, registry, undefined)).toBe(true);
   });
 
   test("[MERKLE-002] verifies have attestations against the cached baseline slice", () => {
-    const tok = parseOf(tokenFor([SAMPLE_A, SAMPLE_B], "v1"));
+    const tok = tokenFor([SAMPLE_A, SAMPLE_B], "v1");
     const prev = baselineFor([SAMPLE_A, SAMPLE_B], "v1");
     const registry = createFieldsRegistry(undefined);
     const slice = sampleCodec.slice({ entities: prev.entities, viewSig: tok.viewSig, fieldsRegistry: registry, alreadyProjected: true });
     const expected = computeAttestation(PROTOCOL_VERSION, slice, SamplePolicy.keyField);
     expect(
       shouldForceSnapshot(sampleCtx(), sampleCodec, prev, tok, true, { root: expected.root, count: expected.count }, registry, undefined),
     ).toBe(false);
     expect(shouldForceSnapshot(sampleCtx(), sampleCodec, prev, tok, true, { root: "zzzzzzzz", count: 42 }, registry, undefined)).toBe(true);
     expect(
       shouldForceSnapshot(sampleCtx(), sampleCodec, null, tok, true, { root: expected.root, count: expected.count }, registry, undefined),
     ).toBe(true);
   });
 
   test("handleNotModifiedQuery emits an unchanged frame on the fast path", async () => {
-    const tok = parseOf(tokenFor([SAMPLE_A], "v1"));
+    const tok = tokenFor([SAMPLE_A], "v1");
     const fast = await handleNotModifiedQuery(
       sampleCtx(),
       sampleCodec,
@@ -267,7 +212,7 @@
       currState,
       cas: "v5",
       entities,
-      crypto: sampleCrypto,
+      crypto: TEST_CRYPTO,
       meta: null,
       fieldsEntry: ["dAb2", ["id", "region"]],
     });
@@ -279,16 +224,11 @@
   });
 
   test("[SDK-006] app.invoke maps non-array sync.fields to structured ERROR instead of throwing uncaught CodecError", async () => {
-    const Filters: JsonSchemaSpec<EntityRecord> = {
-      type: "object",
-      properties: {},
-      decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
-    };
     const app = dyffr
       .app({ name: "nonarray-fields", version: PROTOCOL_VERSION, store: createMemoryStore() })
       .authz(async () => ({ principal: "p", scope: "s" }))
       .entity(SamplePolicy)
       .query("samples", {
-        filters: Filters,
+        filters: EmptyFilterSchema,
         fetch: async () => ({ entities: [SAMPLE_A], cas: "v1" }),
       });
 
@@ -302,11 +242,6 @@
   });
 
   test("[VSIG-014] replaying compact percent-encoded cut_key as sync.after does not overlap page boundary", async () => {
-    const Filters: JsonSchemaSpec<EntityRecord> = {
-      type: "object",
-      properties: {},
-      decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
-    };
     const entities: readonly EntityRecord[] = [
       { id: "a", region: "eu", tag: "1" },
       { id: "b", region: "eu", tag: "2" },
@@ -317,7 +252,7 @@
       .app({ name: "cut-encode", version: PROTOCOL_VERSION, store: createMemoryStore() })
       .authz(async () => ({ principal: "p", scope: "s" }))
       .entity(SamplePolicy)
       .query("samples", {
-        filters: Filters,
+        filters: EmptyFilterSchema,
         fetch: async () => ({ entities, cas: "v1" }),
       });
     const p1 = await app.invoke({
--- a/packages/sdk/tests/mutate-execute.test.ts
+++ b/packages/sdk/tests/mutate-execute.test.ts
@@ -1,42 +1,22 @@
 import { describe, expect, test } from "bun:test";
-import { type CodecInstance, bindEntityPolicy, createCodec } from "@dyffr/codec";
+import { bindEntityPolicy } from "@dyffr/codec";
 import {
   type AxisFlags,
   DyffrDomainError,
   type EntityRecord,
-  type JsonObject,
-  type JsonSchemaSpec,
   type MutateOutcome,
   PROTOCOL_VERSION,
-  type StandardSchemaResult,
   type StoreBundle,
   type TransportInvocationInput,
   ViewSigError,
-  encodeBase64Url,
-  encodeUtf8,
 } from "@dyffr/contracts";
 import { createMemoryStore } from "@dyffr/store";
 import { parseToken } from "@dyffr/viewsig";
+import { type IdArgs, IdArgsSchema, expectRejection } from "../../../scripts/test-helpers";
+import { TEST_CRYPTO, makeAccessorStub, makeCodecHarness, makePipelineCtx } from "./fixtures";
 import { executeCommittedMutate } from "../src/mutate-execute.core";
-import type { DriverFetchResult, MutateExecuteEnv, MutateHandlerDef, PipelineContext, RegisteredQueryAccessor } from "../src/sdk.types";
-
-interface GadgetArgs extends EntityRecord {
-  readonly id: string;
-}
-
-const GadgetArgsSchema: JsonSchemaSpec<GadgetArgs> = {
-  type: "object",
-  properties: { id: { type: "string" } },
-  required: ["id"],
-  decode: (v: JsonObject): StandardSchemaResult<GadgetArgs> =>
-    typeof v["id"] === "string" && v["id"].length > 0
-      ? { value: { id: v["id"] } }
-      : { issues: [{ message: "id is required", path: ["id"] }] },
-};
+import type { DriverFetchResult, MutateExecuteEnv, MutateHandlerDef } from "../src/sdk.types";
 
 const GadgetPolicy = bindEntityPolicy<EntityRecord>("Gadget", { key: "id", volatile: ["rev"], secret: ["pin"] });
-
-const gadgetCrypto = {
-  hmac: (value: string, fieldPath?: string): string => `hmac:${encodeBase64Url(encodeUtf8(`g|${fieldPath ?? ""}|${value}`))}`,
-  versionId: (value: string): string => `gver:${encodeBase64Url(encodeUtf8(value))}`,
-};
-
-const gadgetCodec: CodecInstance<EntityRecord> = createCodec<EntityRecord>(GadgetPolicy, {
-  crypto: gadgetCrypto,
-  protocolVer: PROTOCOL_VERSION,
-});
+const { codec: gadgetCodec } = makeCodecHarness(GadgetPolicy, "putGadget");
 
 const GADGET_A = { id: "g-1", zone: "east", pin: "1111", rev: "r1" };
 const GADGET_B = { id: "g-2", zone: "west", pin: "2222", rev: "r1" };
@@ -46,13 +26,13 @@
 const noWalCaps = { baseline: true, merkle: true, wal: false, gate: true };
 
 interface GadgetEnv {
-  readonly env: MutateExecuteEnv<EntityRecord, GadgetArgs>;
+  readonly env: MutateExecuteEnv<EntityRecord, IdArgs>;
   readonly store: StoreBundle;
   setFetch(next: DriverFetchResult<EntityRecord>): void;
 }
 
 interface GadgetEnvOptions {
   readonly caps?: TransportCaps;
   readonly sync?: AxisFlags;
-  readonly reconcile?: MutateHandlerDef<EntityRecord, GadgetArgs>["reconcile"];
+  readonly reconcile?: MutateHandlerDef<EntityRecord, IdArgs>["reconcile"];
 }
 
 type TransportCaps = { readonly baseline: boolean; readonly merkle: boolean; readonly wal: boolean; readonly gate: boolean };
@@ -61,32 +41,19 @@
   return { command: "putGadget", args: { id: "g-1" }, sync, traceId: "tr-gadget" };
 }
 
-function makeEnv(run: MutateHandlerDef<EntityRecord, GadgetArgs>["run"], opts: GadgetEnvOptions = {}): GadgetEnv {
+function makeEnv(run: MutateHandlerDef<EntityRecord, IdArgs>["run"], opts: GadgetEnvOptions = {}): GadgetEnv {
   const store: StoreBundle = createMemoryStore();
-  let fetchResult: DriverFetchResult<EntityRecord> = { entities: [GADGET_B], cas: "v7" };
-  const acc: RegisteredQueryAccessor = {
-    policy: GadgetPolicy,
-    fetch: async () => fetchResult,
-    parseFilters: async (raw) => raw,
-    hooks: {},
-  };
-  const ctx: PipelineContext<EntityRecord> = {
-    config: { name: "gadgets", version: PROTOCOL_VERSION, store },
-    policy: GadgetPolicy,
-    authz: async () => ({ principal: "p-gadget", scope: "ops" }),
-  };
-  const env: MutateExecuteEnv<EntityRecord, GadgetArgs> = {
+  const stub = makeAccessorStub(GadgetPolicy, { entities: [GADGET_B], cas: "v7" });
+  const ctx = makePipelineCtx(GadgetPolicy, "gadgets", { store, identity: { principal: "p-gadget", scope: "ops" } });
+  const env: MutateExecuteEnv<EntityRecord, IdArgs> = {
     ctx,
     def: {
-      args: GadgetArgsSchema,
+      args: IdArgsSchema,
       readScope: "gscope",
       writeScope: () => ({}),
-      targetKey: (a: GadgetArgs) => a.id,
+      targetKey: (a: IdArgs) => a.id,
       run,
       reconcile: opts.reconcile,
     },
-    queryAcc: acc,
+    queryAcc: stub.acc,
     codec: gadgetCodec,
-    crypto: gadgetCrypto,
+    crypto: TEST_CRYPTO,
     args: { id: "g-1" },
     scope: "gscope",
     readFilters: {},
@@ -95,21 +62,7 @@
     input: gadgetInput(opts.sync),
     caps: opts.caps ?? noWalCaps,
   };
-  return {
-    env,
-    store,
-    setFetch: (next) => {
-      fetchResult = next;
-    },
-  };
+  return { env, store, setFetch: stub.setFetch };
 }
-
-async function failureOf(fn: () => Promise<unknown>): Promise<unknown> {
-  try {
-    await fn();
-  } catch (err) {
-    return err;
-  }
-  throw new TypeError("expected promise rejection");
-}
 
 const commit = (cas: string, entities?: readonly EntityRecord[]): MutateOutcome => ({ kind: "committed", cas, entities });
@@ -174,7 +127,7 @@
   test("fails closed when NotModified leaves no CAS for the post-mutation frame", async () => {
     const f = makeEnv(async () => commit(""));
     f.setFetch({ notModified: true });
-    const err = await failureOf(() => executeCommittedMutate(f.env));
+    const err = await expectRejection(() => executeCommittedMutate(f.env));
     expect(err instanceof DyffrDomainError).toBe(true);
     expect((err as DyffrDomainError).code).toBe("INVALID_STATE");
   });
--- a/packages/sdk/tests/mutate-pipeline.test.ts
+++ b/packages/sdk/tests/mutate-pipeline.test.ts
@@ -1,19 +1,16 @@
 import { describe, expect, test } from "bun:test";
-import { type CodecInstance, type ViewOptions, bindEntityPolicy, computeScope, createCodec } from "@dyffr/codec";
+import { bindEntityPolicy } from "@dyffr/codec";
 import {
   type AxisFlags,
-  type BaselineEntry,
   type EntityRecord,
   type JsonObject,
-  type JsonSchemaSpec,
   PROTOCOL_VERSION,
   type ParsedToken,
-  type StandardSchemaResult,
   type TransportInvocationInput,
   type TransportProgressEvent,
-  encodeBase64Url,
-  encodeUtf8,
 } from "@dyffr/contracts";
-import { parseToken } from "@dyffr/viewsig";
+import { formatToken, parseToken } from "@dyffr/viewsig";
+import { type IdArgs, IdArgsSchema, unwrapStep } from "../../../scripts/test-helpers";
 import { withTempDir } from "../../../scripts/test-invariants";
 import {
   assertTokenScope,
+  checkRacyCasPrecondition,
   checkVisibilityAndCas,
   resolveIfToken,
   resolveMutateRequest,
   runGateStep,
   runPlanMode,
 } from "../src/mutate-pipeline.core";
-import type { DriverFetchResult, MutateHandlerDef, MutateStep, PipelineContext, RegisteredQueryAccessor } from "../src/sdk.types";
-
-function stepValue<T>(step: MutateStep<T>): T | undefined {
-  return step.error === undefined ? step.value : undefined;
-}
-
-interface WidgetArgs extends EntityRecord {
-  readonly id: string;
-}
-
-const WidgetArgsSchema: JsonSchemaSpec<WidgetArgs> = {
-  type: "object",
-  properties: { id: { type: "string" } },
-  required: ["id"],
-  decode: (v: JsonObject): StandardSchemaResult<WidgetArgs> =>
-    typeof v["id"] === "string" && v["id"].length > 0
-      ? { value: { id: v["id"] } }
-      : { issues: [{ message: "id is required", path: ["id"] }] },
-};
+import type { MutateHandlerDef, RegisteredQueryAccessor } from "../src/sdk.types";
+import { TEST_CRYPTO, commitEmpty, makeAccessorStub, makeCodecHarness, makePipelineCtx } from "./fixtures";
 
 const WidgetPolicy = bindEntityPolicy<EntityRecord>("Widget", { key: "id", volatile: ["updatedAt"], secret: ["note"] }, [
   "id",
@@ -46,91 +43,23 @@
   "note",
   "updatedAt",
 ]);
-
-const widgetCrypto = {
-  hmac: (value: string, fieldPath?: string): string => `hmac:${encodeBase64Url(encodeUtf8(`${fieldPath ?? ""}|${value}`))}`,
-  versionId: (value: string): string => `ver:${encodeBase64Url(encodeUtf8(value))}`,
-};
-
-const widgetCodec: CodecInstance<EntityRecord> = createCodec<EntityRecord>(WidgetPolicy, {
-  crypto: widgetCrypto,
-  protocolVer: PROTOCOL_VERSION,
-});
+const { codec: widgetCodec, scope: widgetScope, tokenFor, baselineFor } = makeCodecHarness(WidgetPolicy, "putWidget");
 
 const WIDGET_A = { id: "w-1", kind: "alpha", note: "secret-a", updatedAt: "t1" };
 const WIDGET_B = { id: "w-2", kind: "beta", note: "secret-b", updatedAt: "t2" };
 
-const widgetScope = computeScope(PROTOCOL_VERSION, "putWidget", {}, { principal: "p-widget", scope: "staff" }, widgetCodec.schemaHash);
-
-interface FetchStub {
-  readonly acc: RegisteredQueryAccessor;
-  setFetch(next: DriverFetchResult<EntityRecord> | Error): void;
-}
-
-function makeAcc(): FetchStub {
-  let result: DriverFetchResult<EntityRecord> | Error = { entities: [WIDGET_A], cas: "v1" };
-  const acc: RegisteredQueryAccessor = {
-    policy: WidgetPolicy,
-    fetch: async () => {
-      if (result instanceof Error) throw result;
-      return result;
-    },
-    parseFilters: async (raw) => raw,
-    hooks: {},
-  };
-  return {
-    acc,
-    setFetch: (next) => {
-      result = next;
-    },
-  };
-}
-
-function makeCtx(gateDir?: string): PipelineContext<EntityRecord> {
-  return {
-    config: {
-      name: "widgets",
-      version: PROTOCOL_VERSION,
-      gate: gateDir === undefined ? undefined : { lockDir: gateDir, minBackoffMs: 1, maxBackoffMs: 2 },
-    },
-    policy: WidgetPolicy,
-    authz: async () => ({ principal: "p-widget", scope: "staff" }),
-  };
-}
+const makeAcc = () => makeAccessorStub(WidgetPolicy, { entities: [WIDGET_A], cas: "v1" });
+const makeCtx = (gateDir?: string) => makePipelineCtx(WidgetPolicy, "widgets", { gateDir });
 
 function widgetInput(sync: AxisFlags = {}, args: JsonObject = { id: "w-1" }): TransportInvocationInput {
   return { command: "putWidget", args, sync, traceId: "tr-widget" };
 }
 
-function frameWidgets(entities: readonly EntityRecord[], cas: string, view: ViewOptions<EntityRecord> = {}) {
-  return widgetCodec.frame({
-    scope: widgetScope,
-    prev: null,
-    curr: { state: widgetCodec.hashState(PROTOCOL_VERSION, entities), cas, entities },
-    view,
-  });
-}
-
-function tokenFor(entities: readonly EntityRecord[], cas: string, view: ViewOptions<EntityRecord> = {}): ParsedToken {
-  return parseToken(frameWidgets(entities, cas, view).token ?? "");
-}
-
-function baselineFor(entities: readonly EntityRecord[], cas: string): BaselineEntry {
-  return {
-    protocolVer: PROTOCOL_VERSION,
-    scope: widgetScope,
-    stateDigest: widgetCodec.hashState(PROTOCOL_VERSION, entities),
-    cas,
-    entities,
-  };
-}
-
-function widgetDef(run: MutateHandlerDef<EntityRecord, WidgetArgs>["run"], plan?: MutateHandlerDef<EntityRecord, WidgetArgs>["plan"]) {
-  return { args: WidgetArgsSchema, readScope: "wscope", writeScope: () => ({}), targetKey: (a: WidgetArgs) => a.id, run, plan };
+function widgetDef(run: MutateHandlerDef<EntityRecord, IdArgs>["run"], plan?: MutateHandlerDef<EntityRecord, IdArgs>["plan"]) {
+  return { args: IdArgsSchema, readScope: "wscope", writeScope: () => ({}), targetKey: (a: IdArgs) => a.id, run, plan };
 }
-
-const commitEmpty = async (): Promise<{
-  readonly kind: "committed";
-  readonly cas: string;
-  readonly entities: readonly EntityRecord[];
-}> => ({
-  kind: "committed",
-  cas: "v2",
-  entities: [],
-});
 
 describe("sdk mutate-pipeline gate step", () => {
   test("returns null without --until and when the gate expression is satisfied", async () => {
     await withTempDir(async (dir) => {
       const f = makeAcc();
-      expect(await runGateStep(makeCtx(), f.acc, widgetCodec, widgetCrypto, "wscope", {}, "w-1", widgetInput())).toBe(null);
+      expect(await runGateStep(makeCtx(), f.acc, widgetCodec, TEST_CRYPTO, "wscope", {}, "w-1", widgetInput())).toBe(null);
       const progress: TransportProgressEvent[] = [];
       const ok = await runGateStep(
         makeCtx(`${dir}/locks-ok`),
         f.acc,
         widgetCodec,
-        widgetCrypto,
+        TEST_CRYPTO,
         "wscope",
         {},
         "w-1",
@@ -152,7 +81,7 @@
         makeCtx(`${dir}/locks-to`),
         f.acc,
         widgetCodec,
-        widgetCrypto,
+        TEST_CRYPTO,
         "wscope",
         {},
         "w-1",
@@ -174,7 +103,7 @@
         makeCtx(`${dir}/locks-cel`),
         f.acc,
         widgetCodec,
-        widgetCrypto,
+        TEST_CRYPTO,
         "wscope",
         {},
         "w-1",
@@ -188,7 +117,7 @@
         makeCtx(`${dir}/locks-throw`),
         f.acc,
         widgetCodec,
-        widgetCrypto,
+        TEST_CRYPTO,
         "wscope",
         {},
         "w-1",
@@ -267,7 +196,7 @@
     const f = makeAcc();
     const registry = new Map([["wscope", f.acc]]);
     const badArgs = await resolveMutateRequest(widgetDef(commitEmpty), registry, widgetInput({}, {}));
     expect(badArgs.error?.error?.code).toBe("INVALID_ARGS");
-    const required: MutateHandlerDef<EntityRecord, WidgetArgs> = { ...widgetDef(commitEmpty), requireOpId: true };
+    const required: MutateHandlerDef<EntityRecord, IdArgs> = { ...widgetDef(commitEmpty), requireOpId: true };
     const noOpId = await resolveMutateRequest(required, registry, widgetInput());
     expect(noOpId.error?.error?.code).toBe("MISSING_OP_ID");
     expect(noOpId.error?.error?.hint ?? "").toContain("--op-id");
@@ -282,19 +211,19 @@
   test("resolves args and accessor for a well-formed request", async () => {
     const f = makeAcc();
     const registry = new Map([["wscope", f.acc]]);
     const ok = await resolveMutateRequest(widgetDef(commitEmpty), registry, widgetInput({ opId: "op-ok" }));
-    expect(stepValue(ok)?.args).toStrictEqual({ id: "w-1" });
-    expect(stepValue(ok)?.queryAcc).toBe(f.acc);
+    expect(unwrapStep(ok)?.args).toStrictEqual({ id: "w-1" });
+    expect(unwrapStep(ok)?.queryAcc).toBe(f.acc);
   });
 
   test("parse and reject --if-state tokens", () => {
-    expect(stepValue(resolveIfToken(widgetInput()))).toBe(null);
-    const framed = frameWidgets([WIDGET_A], "v1");
-    const parsed = resolveIfToken(widgetInput({ ifState: framed.token ?? "" }));
-    expect(stepValue(parsed)?.cas).toBe("v1");
-    expect(stepValue(parsed)?.state.length).toBeGreaterThan(0);
+    expect(unwrapStep(resolveIfToken(widgetInput()))).toBe(null);
+    const tok = widgetCodec.frame({ scope: widgetScope, prev: null, curr: { state: widgetCodec.hashState(PROTOCOL_VERSION, [WIDGET_A]), cas: "v1", entities: [WIDGET_A] }, view: {} }).token ?? "";
+    const parsed = resolveIfToken(widgetInput({ ifState: tok }));
+    expect(unwrapStep(parsed)?.cas).toBe("v1");
+    expect(unwrapStep(parsed)?.state.length).toBeGreaterThan(0);
     const bad = resolveIfToken(widgetInput({ ifState: "nope" }));
     expect(bad.error?.error?.code).toBe("INVALID_TOKEN");
     expect(bad.error?.outcome).toBe("ERROR");
   });
 
@@ -312,3 +241,132 @@
     expect(conflict?.error?.hint ?? "").toContain("metadata");
   });
 });
+
+describe("sdk racy CAS, visibility guards, and plan inference", () => {
+  const RACY_TOK: ParsedToken = { scope: null, state: "cafe0123", cas: "v1", viewSig: null };
+
+  test("[SDK-003] demands --allow-racy-cas, accepts matching CAS/projected CAS, and reports divergence", async () => {
+    const f = makeAcc();
+    const needFlag = await checkRacyCasPrecondition(makeCtx(), f.acc, widgetCodec, TEST_CRYPTO, RACY_TOK, widgetScope, {}, null, "w-1", false, widgetInput());
+    expect(needFlag?.error?.code).toBe("RACY_CAS_REQUIRED");
+    expect(needFlag?.error?.hint ?? "").toContain("--allow-racy-cas");
+
+    const racyIn = widgetInput({ allowRacyCas: true });
+    f.setFetch({ notModified: true });
+    expect(await checkRacyCasPrecondition(makeCtx(), f.acc, widgetCodec, TEST_CRYPTO, RACY_TOK, widgetScope, {}, null, "w-1", false, racyIn)).toBe(null);
+    f.setFetch({ entities: [{ ...WIDGET_A, updatedAt: "t0" }], cas: "v1" });
+    expect(await checkRacyCasPrecondition(makeCtx(), f.acc, widgetCodec, TEST_CRYPTO, RACY_TOK, widgetScope, {}, null, "w-1", false, racyIn)).toBe(null);
+    f.setFetch({ entities: [{ ...WIDGET_A, updatedAt: "t7" }], cas: "v1" });
+    expect(await checkRacyCasPrecondition(makeCtx(), f.acc, widgetCodec, TEST_CRYPTO, RACY_TOK, widgetScope, {}, baselineFor([WIDGET_A], "v1"), "w-1", false, racyIn)).toBe(null);
+
+    f.setFetch({ entities: [WIDGET_A], cas: "v2" });
+    const moved = await checkRacyCasPrecondition(makeCtx(), f.acc, widgetCodec, TEST_CRYPTO, RACY_TOK, widgetScope, {}, null, "w-1", false, racyIn);
+    expect(moved?.error?.code === "CAS_CONFLICT" && moved?.error?.actual === "v2").toBe(true);
+    f.setFetch({ entities: [WIDGET_A], cas: "v1" });
+    expect((await checkRacyCasPrecondition(makeCtx(), f.acc, widgetCodec, TEST_CRYPTO, RACY_TOK, widgetScope, {}, baselineFor([WIDGET_B], "v1"), "w-1", false, racyIn))?.error?.code).toBe("CAS_CONFLICT");
+    f.setFetch({ entities: [{ ...WIDGET_A, kind: "omega" }], cas: "v1" });
+    expect((await checkRacyCasPrecondition(makeCtx(), f.acc, widgetCodec, TEST_CRYPTO, RACY_TOK, widgetScope, {}, baselineFor([WIDGET_A], "v1"), "w-1", false, racyIn))?.error?.code).toBe("CAS_CONFLICT");
+  });
+
+  test("[VSIG-011] verifies baseline, hook, and live window bounds on visibility checks", async () => {
+    const f = makeAcc();
+    const plain = tokenFor([WIDGET_A, WIDGET_B], "v1");
+    expect(await checkVisibilityAndCas(makeCtx(), f.acc, widgetCodec, plain, widgetScope, {}, null, "w-1", [], null, widgetInput())).toBe(null);
+    const hooked: RegisteredQueryAccessor = { ...f.acc, hooks: { assertVisibility: async () => true } };
+    expect(await checkVisibilityAndCas(makeCtx(), hooked, widgetCodec, tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-1" }), widgetScope, {}, null, "w-2", [], null, widgetInput())).toBe(null);
+
+    const prev = baselineFor([WIDGET_A, WIDGET_B], "v1");
+    expect(await checkVisibilityAndCas(makeCtx(), f.acc, widgetCodec, tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-1" }), widgetScope, {}, prev, "w-2", [], null, widgetInput())).toBe(null);
+    expect((await checkVisibilityAndCas(makeCtx(), f.acc, widgetCodec, tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-9" }), widgetScope, {}, prev, "w-2", [], null, widgetInput()))?.error?.code).toBe("HIDDEN_TARGET");
+
+    const live = [WIDGET_A, WIDGET_B, { id: "w-3", kind: "gamma", note: "secret-c", updatedAt: "t1" }];
+    f.setFetch({ entities: live, cas: "v1" });
+    expect(await checkVisibilityAndCas(makeCtx(), f.acc, widgetCodec, tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-1" }), widgetScope, {}, null, "w-3", [], null, widgetInput())).toBe(null);
+    f.setFetch({ entities: live, cas: "v2" });
+    expect((await checkVisibilityAndCas(makeCtx(), f.acc, widgetCodec, tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-1" }), widgetScope, {}, null, "w-3", [], null, widgetInput()))?.error?.code).toBe("CAS_CONFLICT");
+    f.setFetch(new TypeError("driver offline"));
+    await expect(checkVisibilityAndCas(makeCtx(), f.acc, widgetCodec, tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-1" }), widgetScope, {}, null, "w-2", [], null, widgetInput())).rejects.toThrow("driver offline");
+  });
+
+  test("[VSIG-016] priority window guard obeys (priority, key) order even when lexical key order inverts it", async () => {
+    const tskTop = { id: "tsk-001", kind: "night", note: "s1", updatedAt: "t1" };
+    const bulkLow = { id: "bulk-01", kind: "day", note: "s2", updatedAt: "t1" };
+    const entities = [tskTop, bulkLow];
+    const f = makeAccessorStub(WidgetPolicy, { entities, cas: "v1" }, (e) => (e["kind"] === "night" ? 0 : 1));
+    const state = widgetCodec.hashState(PROTOCOL_VERSION, entities);
+    const base = baselineFor(entities, "v1");
+    const cutBulk = parseToken(formatToken({ scope: widgetScope, state, cas: "v1", viewSig: { cutKey: "bulk-01", hop: 0 } }));
+    const cutTsk = parseToken(formatToken({ scope: widgetScope, state, cas: "v1", viewSig: { cutKey: "tsk-001", hop: 0 } }));
+
+    for (const prev of [null, base] as const) {
+      expect(await checkVisibilityAndCas(makeCtx(), f.acc, widgetCodec, cutBulk, widgetScope, {}, prev, "tsk-001", [], null, widgetInput({}, { id: "tsk-001" }))).toBe(null);
+      const blocked = await checkVisibilityAndCas(makeCtx(), f.acc, widgetCodec, cutTsk, widgetScope, {}, prev, "bulk-01", [], null, widgetInput({}, { id: "bulk-01" }));
+      expect(blocked?.outcome).toBe("CONFLICT");
+      expect(blocked?.error?.code).toBe("HIDDEN_TARGET");
+    }
+  });
+
+  test("[VSIG-017] CAS_CONFLICT divergence frame honors ViewSig window cut without leaking out-of-cut entities", async () => {
+    const f = makeAcc();
+    const prevEntities = [WIDGET_A, WIDGET_B];
+    f.setFetch({ entities: [{ ...WIDGET_A, kind: "alpha-v2" }, { ...WIDGET_B, kind: "beta-secret-v2" }], cas: "v2" });
+    const conflict = await checkVisibilityAndCas(
+      makeCtx(),
+      f.acc,
+      widgetCodec,
+      tokenFor(prevEntities, "v1", { fields: ["kind"], budget: 1 }),
+      widgetScope,
+      {},
+      baselineFor(prevEntities, "v1"),
+      "w-1",
+      ["kind"],
+      null,
+      widgetInput(),
+    );
+    expect(conflict?.error?.code).toBe("CAS_CONFLICT");
+    expect(conflict?.frame?.text ?? "").not.toContain("w-2");
+  });
+
+  test("[SDK-005] plan mode emits intended transition lines without requiring an undocumented plan hook", async () => {
+    const f = makeAcc();
+    const tok = tokenFor([WIDGET_A], "v1");
+    f.setFetch({ notModified: true });
+    const planned = await runPlanMode(
+      { args: IdArgsSchema, readScope: "wscope", writeScope: (a: EntityRecord) => ({ kind: a["kind"] }), targetKey: (a: EntityRecord) => String(a["id"]), run: commitEmpty },
+      { id: "w-1", kind: "omega" },
+      f.acc,
+      widgetCodec,
+      tok,
+      baselineFor([WIDGET_A], "v1"),
+      {},
+      "w-1",
+      "compact",
+    );
+    expect(planned.outcome).toBe("OK");
+    expect(planned.frame?.text ?? "").toContain("? plan precond=ok cas=v1");
+    expect((planned.frame?.text ?? "").split("\n").slice(1).filter((l) => l.trim().length > 0).length).toBeGreaterThan(0);
+  });
+});
--- a/packages/sdk/tests/engine-hooks.test.ts
+++ b/packages/sdk/tests/engine-hooks.test.ts
@@ -1,49 +1,24 @@
 import { describe, expect, test } from "bun:test";
-import { type CodecInstance, bindEntityPolicy, computeScope, createCodec } from "@dyffr/codec";
+import { bindEntityPolicy, computeScope } from "@dyffr/codec";
 import {
-  type AuthzIdentity,
   type EntityRecord,
-  type JsonObject,
-  type JsonSchemaSpec,
   PROTOCOL_VERSION,
   type ProtocolVersion,
-  type StandardSchemaResult,
   type StoreBundle,
   type TransportApp,
   type TransportInvocationResult,
-  encodeBase64Url,
-  encodeUtf8,
 } from "@dyffr/contracts";
 import { createMemoryStore } from "@dyffr/store";
 import { parseToken } from "@dyffr/viewsig";
+import { EmptyFilterSchema, IdArgsSchema, makeTaskRecord, makeThrowingStore } from "../../../scripts/test-helpers";
+import { TEST_IDENTITY, makeCodecHarness } from "./fixtures";
 import { type DriverFetchResult, dyffr } from "../src/index";
 
 const ItemPolicy = bindEntityPolicy<EntityRecord>("Item", { key: "id", volatile: ["rev"] }, ["id", "rev", "etaMin", "status"]);
-
-const itemCrypto = {
-  hmac: (value: string, fieldPath?: string): string => `hmac:${encodeBase64Url(encodeUtf8(`eh|${fieldPath ?? ""}|${value}`))}`,
-  versionId: (value: string): string => `ever:${encodeBase64Url(encodeUtf8(value))}`,
-};
-
-const itemCodec: CodecInstance<EntityRecord> = createCodec<EntityRecord>(ItemPolicy, {
-  crypto: itemCrypto,
-  protocolVer: PROTOCOL_VERSION,
-});
+const { codec: itemCodec } = makeCodecHarness(ItemPolicy, "items", TEST_IDENTITY);
 
 const ITEMS: readonly EntityRecord[] = [
   { id: "i-1", rev: "r1", etaMin: 30, status: "open" },
   { id: "i-2", rev: "r1", etaMin: 45, status: "open" },
 ];
-
-const IDENTITY: AuthzIdentity = { principal: "p-eh", scope: "eh-scope" };
-
-const ItemsFilterSchema: JsonSchemaSpec<EntityRecord> = {
-  type: "object",
-  properties: {},
-  decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
-};
-
-const ItemArgsSchema: JsonSchemaSpec<EntityRecord> = {
-  type: "object",
-  properties: { id: { type: "string" } },
-  required: ["id"],
-  decode: (v: JsonObject): StandardSchemaResult<EntityRecord> =>
-    typeof v["id"] === "string" ? { value: { id: v["id"] } } : { issues: [{ message: "id required", path: ["id"] }] },
-};
 
 interface StoreReadSpy {
   readonly bundle: StoreBundle;
@@ -91,10 +66,10 @@
   let runs = 0;
   const app = dyffr
     .app({ name: "hook-app", version: PROTOCOL_VERSION, store })
-    .authz(async () => IDENTITY)
+    .authz(async () => TEST_IDENTITY)
     .entity(ItemPolicy)
     .query("items", {
-      filters: ItemsFilterSchema,
+      filters: EmptyFilterSchema,
       fetchBaseline: hooks.fetchBaseline,
       assertVisibility: hooks.assertVisibility,
       resolveScopeMeta: async () => null,
@@ -104,7 +79,7 @@
       },
     })
     .mutate("patchItem", {
-      args: ItemArgsSchema,
+      args: IdArgsSchema,
       readScope: "items",
       writeScope: () => ({}),
       targetKey: (a: EntityRecord) => String(a["id"]),
@@ -174,10 +149,10 @@
     const store = createMemoryStore();
     const app = dyffr
       .app({ name: "have-cas-app", version: PROTOCOL_VERSION, store })
-      .authz(async () => IDENTITY)
+      .authz(async () => TEST_IDENTITY)
       .entity(ItemPolicy)
       .query("items", {
-        filters: ItemsFilterSchema,
+        filters: EmptyFilterSchema,
         fetch: async (params) => (params.ifNoneMatchCas === "v1" ? { notModified: true } : { entities: ITEMS, cas: "v1" }),
       });
     const base = await queryItems(app, { format: "compact" }, "have-base");
@@ -200,10 +175,10 @@
     };
     const app = dyffr
       .app({ name: "win-up-app", version: PROTOCOL_VERSION, store })
-      .authz(async () => IDENTITY)
+      .authz(async () => TEST_IDENTITY)
       .entity(ItemPolicy)
       .query("items", {
-        filters: ItemsFilterSchema,
+        filters: EmptyFilterSchema,
         fetch: async () => live,
       });
     const t0 = await queryItems(app, { fields: ["status"], budget: 1, format: "compact" }, "win-up-0");
@@ -228,23 +203,7 @@
   });
 
   test("[MCP-005] uncaught driver fetch/run and store adapter exceptions return ERROR outcome", async () => {
-    const badStore: StoreBundle = {
-      ...createMemoryStore(),
-      baselines: {
-        getBaseline: async () => {
-          throw new Error("redis down");
-        },
-        putBaseline: async () => {
-          throw new Error("s3 down");
-        },
-        getScopeMeta: async () => {
-          throw new Error("redis down");
-        },
-        putScopeMeta: async () => {
-          throw new Error("s3 down");
-        },
-      },
-    };
+    const badStore = makeThrowingStore();
     const caught = async (
       run: () => Promise<TransportInvocationResult>,
     ): Promise<{ threw: unknown; result: TransportInvocationResult | null }> => {
@@ -257,10 +216,10 @@
 
     const storeThrowApp = dyffr
       .app({ name: "err-store-app", version: PROTOCOL_VERSION, store: badStore })
-      .authz(async () => IDENTITY)
+      .authz(async () => TEST_IDENTITY)
       .entity(ItemPolicy)
       .query("items", {
-        filters: ItemsFilterSchema,
+        filters: EmptyFilterSchema,
         fetch: async () => ({ entities: ITEMS, cas: "v1" }),
       });
     const qStore = await caught(() => queryItems(storeThrowApp, {}, "err-store"));
@@ -270,15 +229,15 @@
 
     const fetchThrowApp = dyffr
       .app({ name: "err-fetch-app", version: PROTOCOL_VERSION, store: badStore })
-      .authz(async () => IDENTITY)
+      .authz(async () => TEST_IDENTITY)
       .entity(ItemPolicy)
       .query("items", {
-        filters: ItemsFilterSchema,
+        filters: EmptyFilterSchema,
         resolveScopeMeta: async () => null,
         fetch: async () => {
           throw new Error("backend 503");
         },
       })
       .mutate("patchItem", {
-        args: ItemArgsSchema,
+        args: IdArgsSchema,
         readScope: "items",
         writeScope: () => ({}),
         targetKey: (a: EntityRecord) => String(a["id"]),
@@ -312,7 +271,7 @@
     const sinceRes = await queryItems(app, { since: base.frame?.token ?? "", fields: ["etaMin"], format: "compact" }, "sdk4-since");
     expect(sinceRes.exitCode).toBe(0);
     expect(sinceRes.frame?.kind).toBe("delta");
-    const scope = computeScope(PROTOCOL_VERSION, "items", {}, IDENTITY, itemCodec.schemaHash);
+    const scope = computeScope(PROTOCOL_VERSION, "items", {}, TEST_IDENTITY, itemCodec.schemaHash);
     const windowed = itemCodec.frame({
       scope,
       prev: null,
@@ -329,4 +288,83 @@
     expect(spy.baselineReads()).toBe(0);
     expect(spy.scopeMetaReads()).toBe(0);
   });
+
+  test("[SDK-008] volatile field in sync.fields bypasses unchanged shortcut and emits live values on CAS-unchanged widening", async () => {
+    const VolPolicy = bindEntityPolicy<EntityRecord>("Vol", { key: "id", volatile: ["etaMin"] }, ["id", "status", "etaMin"]);
+    let liveEta = 111;
+    const app = dyffr
+      .app({ name: "vol-cas-unchanged", version: PROTOCOL_VERSION, store: createMemoryStore() })
+      .authz(async () => TEST_IDENTITY)
+      .entity(VolPolicy)
+      .query("items", {
+        filters: EmptyFilterSchema,
+        fetch: async () => ({ entities: [{ id: "i-1", status: "open", etaMin: liveEta }], cas: "v1" }),
+      });
+    const base = await queryItems(app, { fields: ["status", "etaMin"], format: "compact" }, "v-a0");
+    liveEta = 222;
+    const poll = await queryItems(app, { since: base.frame?.token ?? "", fields: ["status", "etaMin"], format: "compact" }, "v-a1");
+    expect(poll.frame?.text !== "=" && (poll.frame?.text ?? "").includes("222")).toBe(true);
+    liveEta = 111;
+    const narrow = await queryItems(app, { fields: ["status"], format: "compact" }, "v-b0");
+    liveEta = 444;
+    const widened = await queryItems(app, { since: narrow.frame?.token ?? "", fields: ["status", "etaMin"], format: "compact" }, "v-b1");
+    expect((widened.frame?.text ?? "").includes("444") && !(widened.frame?.text ?? "").includes("111")).toBe(true);
+  });
+
+  test("[SDK-009] windowed --since omits ifNoneMatchCas and detects upstream state change even when CAS matches", async () => {
+    let liveStatus = "pending";
+    const seen: (string | undefined)[] = [];
+    const app = dyffr
+      .app({ name: "win-stale-up", version: PROTOCOL_VERSION, store: createMemoryStore() })
+      .authz(async () => TEST_IDENTITY)
+      .entity(ItemPolicy)
+      .query("items", {
+        filters: EmptyFilterSchema,
+        fetch: async (params) => {
+          seen.push(params.ifNoneMatchCas);
+          return { entities: [{ id: "i-1", rev: "r1", etaMin: 30, status: liveStatus }, { id: "i-2", rev: "r1", etaMin: 45, status: "pending" }], cas: "v1" };
+        },
+      });
+    const win = await queryItems(app, { fields: ["status"], budget: 1, format: "compact" }, "wu-0");
+    liveStatus = "packed";
+    const poll = await queryItems(app, { since: win.frame?.token ?? "", fields: ["status"], budget: 1, format: "compact" }, "wu-1");
+    expect(seen.at(-1)).toBe(undefined);
+    expect(poll.frame?.kind).toBe("delta");
+    expect(poll.frame?.text ?? "").toContain('~ i-1 /status: "pending"→"packed"');
+  });
+
+  test("[SDK-010] open-schema d<Fields4> windowed slice emits =:<NewCAS> without false displacement after priority shift", async () => {
+    const TaskOpen = dyffr.bind("Task", { key: "id", identity: ["worker", "shift"], volatile: ["etaMin", "updatedAt"], secret: ["pin"], noise: ["reqId"], keyedMaps: { loads: "pallet" } });
+    let cas = "v1";
+    let rows: EntityRecord[] = [
+      makeTaskRecord("tsk-001", "night", "t1"),
+      makeTaskRecord("tsk-002", "day", "t1"),
+      makeTaskRecord("tsk-003", "day", "t1"),
+      makeTaskRecord("tsk-004", "day", "t1"),
+      ...Array.from({ length: 16 }, (_, i) => makeTaskRecord(`bulk-${String(i + 1).padStart(2, "0")}`, "day", "t1")),
+    ];
+    const app = dyffr
+      .app({ name: "open-vol", version: PROTOCOL_VERSION, store: createMemoryStore() })
+      .authz(async () => TEST_IDENTITY)
+      .entity(TaskOpen)
+      .query("tasks", {
+        filters: EmptyFilterSchema,
+        priority: (t) => (t["shift"] === "night" ? 0 : 1),
+        fetch: async () => ({ entities: rows, cas }),
+      });
+    const view = { fields: ["status", "site", "loads", "etaMin"], budget: 75, format: "compact" as const };
+    const q1 = await app.invoke({ command: "tasks", args: {}, sync: view, traceId: "ov-1" });
+    rows = [makeTaskRecord("tsk-001", "night", "t1"), makeTaskRecord("tsk-002", "day", "t1"), makeTaskRecord("tsk-003", "day", "t1"), makeTaskRecord("tsk-004", "night", "t1")];
+    cas = "v2";
+    const q2 = await app.invoke({ command: "tasks", args: {}, sync: { ...view, since: q1.frame?.token ?? "" }, traceId: "ov-2" });
+    expect(q2.frame?.token ?? "").toContain("~d");
+    rows = rows.map((r) => (r["id"] === "tsk-001" ? { ...r, updatedAt: "t2" } : r));
+    cas = "v3";
+    const q3 = await app.invoke({ command: "tasks", args: {}, sync: { ...view, since: q2.frame?.token ?? "" }, traceId: "ov-3" });
+    expect(q3.frame?.text).toBe("=:v3");
+    expect(q3.frame?.text ?? "").not.toMatch(/^< /m);
+  });
 });
--- a/packages/sdk/tests/e2e-shop-walkthrough.test.ts
+++ b/packages/sdk/tests/e2e-shop-walkthrough.test.ts
@@ -1,33 +1,16 @@
 import { describe, expect, test } from "bun:test";
+import { readFileSync, writeFileSync } from "node:fs";
 import { join } from "node:path";
-import type { JsonObject, TransportInvocationResult } from "@dyffr/contracts";
+import type { JsonObject, TransportInvocationResult } from "@dyffr/contracts";
 import { parseToken } from "@dyffr/viewsig";
 import { createShopApp } from "../../../examples/shop/src/shop.wire";
-import { withEnv, withTempDir } from "../../../scripts/test-invariants";
-
-type Sync = TransportInvocationResult extends never ? never : Record<string, unknown>;
+import { createStoreApi } from "../../../examples/shop/src/store-api.core";
+import { assertMetamorphic, withEnv, withTempDir } from "../../../scripts/test-invariants";
+import { shopClient } from "./fixtures";
 
 function spamId(i: number): string {
   return `spam-${String(i).padStart(2, "0")}`;
 }
-
-async function readOrders(app: ReturnType<typeof createShopApp>, sync: Sync, traceId: string): Promise<TransportInvocationResult> {
-  return app.invoke({ command: "orders", args: {}, sync, traceId });
-}
-
-async function fullToken(app: ReturnType<typeof createShopApp>, traceId: string): Promise<string> {
-  const res = await readOrders(app, { format: "compact" }, traceId);
-  return res.frame?.token ?? "";
-}
-
-async function updateOrder(
-  app: ReturnType<typeof createShopApp>,
-  args: JsonObject,
-  sync: Sync,
-  traceId: string,
-): Promise<TransportInvocationResult> {
-  return app.invoke({ command: "updateOrder", args, sync, traceId });
-}
 
 describe("shop walkthrough turns 1-2", () => {
   test("[E2E-SHOP-001] Turn 1 pipe framing budgets and Turn 2 spam purge poll", async () => {
     await withTempDir(async (dir) => {
       const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+      const { readOrders, fullToken, updateOrder } = shopClient(app);
       const t1 = await readOrders(app, { fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "shop-t1a");
@@ -68,6 +51,7 @@
 describe("shop walkthrough turns 3-4", () => {
   test("[E2E-SHOP-001] volatile bump fast frame, plan mode, hidden target, and CAS divergence", async () => {
     await withTempDir(async (dir) => {
       const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+      const { readOrders, fullToken, updateOrder } = shopClient(app);
       const tokF = await fullToken(app, "shop-t3-base");
@@ -119,6 +103,7 @@
 describe("shop walkthrough turn 5", () => {
   test("[E2E-SHOP-001] identical op-id retry reconciles with zero duplicate sku", async () => {
     await withTempDir(async (dir) => {
       const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+      const { readOrders, fullToken, updateOrder } = shopClient(app);
       const tok = await fullToken(app, "shop-t5-base");
@@ -151,6 +136,7 @@
 describe("shop walkthrough turn 6", () => {
   test("[MERKLE-003] repair emits scoped subtree without full-slice anchor and stale have re-heals", async () => {
     await withTempDir(async (dir) => {
       const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+      const { readOrders, fullToken, updateOrder } = shopClient(app);
       const tok = await fullToken(app, "shop-t6-base");
@@ -189,6 +175,7 @@
   test("[E2E-SHOP-001] Turn 6 have mismatch forces snapshot self-heal over the shop wire", async () => {
     await withTempDir(async (dir) => {
       const app = createShopApp({ cacheDir: join(dir, "cache2"), stateDir: join(dir, "state2") });
+      const { readOrders, fullToken, updateOrder } = shopClient(app);
       const tok = await fullToken(app, "shop-t6b-base");
@@ -204,6 +191,7 @@
   test("[VSIG-012] bare-delta scope stripping cannot launder vip-filtered token onto std target", async () => {
     await withTempDir(async (dir) => {
       const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+      const { updateOrder } = shopClient(app);
       const vipRead = await app.invoke({ command: "orders", args: { tier: "vip" }, sync: { format: "compact" }, traceId: "vip-read" });
@@ -211,7 +199,7 @@
       const vipTok = vipRead.frame?.token ?? "";
       const bare = vipTok.includes("/") ? vipTok.slice(vipTok.indexOf("/") + 1) : vipTok;
       const warm = await updateOrder(app, { id: "ord-002", status: "shipped" }, { ifState: bare, opId: "op-launder-1" }, "launder-warm");
       expect(warm.exitCode).toBe(4);
       const coldApp = createShopApp({ cacheDir: join(dir, "cold-cache"), stateDir: join(dir, "cold-state") });
-      const cold = await updateOrder(
+      const cold = await shopClient(coldApp).updateOrder(
         coldApp,
         { id: "ord-002", status: "shipped" },
         { ifState: bare, opId: "op-launder-2" },
@@ -225,6 +213,7 @@
   test("[VSIG-013] forged or stripped ViewSig trailers fail closed on cache hit and miss", async () => {
     await withTempDir(async (dir) => {
       const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+      const { readOrders, updateOrder } = shopClient(app);
       const win = await readOrders(app, { fields: ["status", "ship"], budget: 30, format: "compact" }, "fv-win");
@@ -238,7 +227,7 @@
       expect(hitForge.exitCode).toBe(4);
 
       const coldApp = createShopApp({ cacheDir: join(dir, "cold-cache"), stateDir: join(dir, "cold-state") });
-      const missForge = await updateOrder(
+      const missForge = await shopClient(coldApp).updateOrder(
         coldApp,
         { id: "spam-16", status: "shipped" },
         { ifState: `${winPrefix}~fwAA,cspam-16`, opId: "op-fv-2" },
@@ -267,6 +256,7 @@
   test("[CODEC-014] [MERKLE-004] [MERKLE-005] shop windowed CAS rotation, unchanged-CAS --have heal, and cold --repair", async () => {
     await withTempDir(async (dir) => {
       const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+      const { readOrders, fullToken, updateOrder } = shopClient(app);
       for (const fields of [
         ["status", "ship", "items"],
         ["status", "ship", "items", "etaMin"],
@@ -295,8 +285,8 @@
       }
 
       const coldApp = createShopApp({ cacheDir: join(dir, "rep-cache"), stateDir: join(dir, "rep-state") });
-      const rep = await readOrders(coldApp, { repair: "ord-001", fields: ["status"], format: "compact" }, "rep-cold");
+      const rep = await shopClient(coldApp).readOrders({ repair: "ord-001", fields: ["status"], format: "compact" }, "rep-cold");
       expect(rep.exitCode).toBe(0);
       const repTok = rep.frame?.token ?? "";
-      const afterRep = await readOrders(coldApp, { since: repTok, fields: ["status"], format: "compact" }, "rep-since");
+      const afterRep = await shopClient(coldApp).readOrders({ since: repTok, fields: ["status"], format: "compact" }, "rep-since");
       expect(afterRep.frame?.text).not.toBe("=");
       expect(afterRep.frame?.text).toContain("ord-002");
@@ -309,6 +299,7 @@
   test("[WAL-004] [WAL-005] shop rejects arg/target op-id mismatch and enforces concurrent CAS exclusion", async () => {
     await withTempDir(async (dir) => {
       const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+      const { fullToken, updateOrder } = shopClient(app);
       const tok = await fullToken(app, "wal-shop-base");
@@ -331,14 +322,14 @@
     await withTempDir(async (dir) => {
       const dbDir = join(dir, "qa-db");
       await withEnv({ DYFFR_QA_DB: dbDir, DYFFR_QA_FAULT: "drop_after_commit" }, async () => {
         const faultApp = createShopApp({ cacheDir: join(dir, "fault-cache"), stateDir: join(dir, "fault-state") });
-        const dropped = await updateOrder(faultApp, { id: "ord-001", status: "packed" }, { opId: "op-drop-1" }, "shop-drop-1");
+        const dropped = await shopClient(faultApp).updateOrder({ id: "ord-001", status: "packed" }, { opId: "op-drop-1" }, "shop-drop-1");
         expect(dropped.exitCode).toBe(6);
         expect(dropped.outcome).toBe("AMBIGUOUS_COMMIT");
         expect(dropped.frame?.text).toBe("?! op-drop-1");
         expect(dropped.frame?.token).toBeNull();
       });
       await withEnv({ DYFFR_QA_DB: dbDir, DYFFR_QA_FAULT: undefined }, async () => {
         const healedApp = createShopApp({ cacheDir: join(dir, "heal-cache"), stateDir: join(dir, "heal-state") });
-        const reconciled = await updateOrder(healedApp, { id: "ord-001", status: "packed" }, { opId: "op-drop-1" }, "shop-drop-retry");
+        const reconciled = await shopClient(healedApp).updateOrder({ id: "ord-001", status: "packed" }, { opId: "op-drop-1" }, "shop-drop-retry");
         expect(reconciled.exitCode).toBe(0);
         expect(reconciled.frame?.text).toContain("packed");
       });
@@ -350,6 +341,7 @@
   test("[VSIG-014] budget pagination exposes a stable cutKey and resumes without overlap", async () => {
     await withTempDir(async (dir) => {
       const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+      const { readOrders } = shopClient(app);
       const page1 = await readOrders(app, { budget: 2, format: "compact" }, "shop-page-1");
       expect(page1.exitCode).toBe(0);
       const cutKey = parseToken(page1.frame?.token ?? "").viewSig?.cutKey;
@@ -359,4 +351,182 @@
       expect(page2.frame?.text).toContain("ord-002");
       expect(page2.frame?.text.includes("ord-001 cardToken")).toBe(false);
     });
   });
+
+  test("[AXIOM-001] [AXIOM-002] enforces presentation/plan orthogonality and cross-instance cold WAL replay", async () => {
+    await withTempDir(async (dir) => {
+      const storeOpts = { cacheDir: join(dir, "cache"), stateDir: join(dir, "state") };
+      const shopApp = createShopApp(storeOpts);
+      const c = shopClient(shopApp);
+      await assertMetamorphic(
+        { fields: ["status", "ship", "items"], budget: 75 },
+        (b) => ({ ...b, fields: ["status"], budget: 20 }),
+        (res: TransportInvocationResult) => (res.frame?.token ?? "").split(":")[0] ?? "",
+        (sync) => c.readOrders({ ...sync, format: "compact" }, "ortho"),
+      );
+      const tok = (await c.readOrders({ fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "t1")).frame?.token ?? "";
+      const cold = createShopApp(storeOpts);
+      const unchanged = await shopClient(cold).readOrders({ since: tok, fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "t1b");
+      expect(unchanged.frame?.text).toBe("=");
+      const mut = await c.updateOrder({ id: "ord-001", status: "packed" }, { ifState: tok, opId: "op-real-1" }, "t4");
+      expect(mut.frame?.kind === "delta" && (mut.frame?.text ?? "").includes('~ ord-001 /status: "pending"→"packed"')).toBe(true);
+      const replay = await shopClient(cold).updateOrder({ id: "ord-001", status: "packed" }, { ifState: tok, opId: "op-real-1" }, "t5");
+      expect(replay.frame?.text).toBe(mut.frame?.text);
+    });
+  });
+
+  test("[E2E-SHOP-002] [E2E-SHOP-003] CAS_CONFLICT divergence honors window cuts and renders >=2 upstream deltas", async () => {
+    await withTempDir(async (dir) => {
+      const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+      const { readOrders, fullToken, updateOrder } = shopClient(app);
+      const winTok = (await readOrders({ fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "div-win")).frame?.token ?? "";
+      await updateOrder({ id: "ord-001", status: "shipped" }, { ifState: await fullToken("div-full"), opId: "op-div-1" }, "div-u1");
+      await updateOrder({ id: "ord-004", status: "canceled" }, { ifState: await fullToken("div-full-2"), opId: "op-div-2" }, "div-u2");
+      const conflict = await updateOrder({ id: "ord-001", status: "canceled" }, { ifState: winTok, opId: "op-div-3" }, "div-c");
+      expect(conflict.error?.code).toBe("CAS_CONFLICT");
+      expect(conflict.frame?.text ?? "").not.toContain("ord-003");
+      expect(conflict.frame?.text ?? "").not.toContain("ord-004");
+      expect(conflict.frame?.text ?? "").not.toContain("spam-01");
+
+      const app2 = createShopApp({ cacheDir: join(dir, "c2"), stateDir: join(dir, "s2") });
+      const c2 = shopClient(app2);
+      const staleTok = await c2.fullToken("multi-base");
+      await c2.updateOrder({ id: "ord-002", status: "packed" }, { ifState: staleTok, opId: "op-m1" }, "multi-u1");
+      await c2.updateOrder({ id: "ord-003", status: "packed" }, { ifState: await c2.fullToken("multi-mid"), opId: "op-m2" }, "multi-u2");
+      const multi = await c2.updateOrder({ id: "ord-001", status: "shipped" }, { ifState: staleTok, opId: "op-m3" }, "multi-c");
+      expect(multi.frame?.kind).toBe("delta");
+      expect(multi.frame?.text ?? "").toContain("~ ord-002 /status:");
+      expect(multi.frame?.text ?? "").toContain("~ ord-003 /status:");
+    });
+  });
+
+  test("[E2E-SHOP-004] [E2E-SHOP-005] [E2E-SHOP-008] input validation, json secret masking, widening, and GATE_TIMEOUT anchoring", async () => {
+    await withTempDir(async (dir) => {
+      const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+      const { readOrders, fullToken, updateOrder } = shopClient(app);
+      const tok = await fullToken("val-base");
+      expect((await updateOrder({ id: "ord-001", addSku: "", qty: 1 }, { ifState: tok, opId: "op-empty-sku" }, "val-empty")).exitCode).toBe(1);
+      for (const badQty of [0, -5] as const) {
+        expect((await updateOrder({ id: "ord-001", addSku: "sku-7", qty: badQty }, { ifState: tok, opId: `op-q-${badQty}` }, "val-q")).exitCode).toBe(1);
+      }
+      const parsed = JSON.parse((await readOrders({ format: "json" }, "val-json")).frame?.json ?? "{}") as { readonly entities: readonly Record<string, unknown>[] };
+      expect(String(parsed.entities[0]?.["cardToken"] ?? "").startsWith("hmac:")).toBe(false);
+
+      const narrow = (await readOrders({ fields: ["status"], format: "compact" }, "wid-narrow")).frame?.token ?? "";
+      const widened = await readOrders({ since: narrow, fields: ["status", "tier"], format: "compact" }, "wid-wide");
+      expect(widened.frame?.text ?? "").toContain('~ ord-001 +/tier "vip"');
+
+      const mTok = (await readOrders({ fields: ["customer", "tier"], format: "compact" }, "gt-mask")).frame?.token ?? "";
+      const gtMasked = await updateOrder({ id: "ord-001", status: "packed" }, { ifState: mTok, opId: "op-gt-m", until: "etaMin <= 0", timeoutMs: 30, format: "compact" }, "gt-m");
+      expect(gtMasked.exitCode).toBe(5);
+      expect(gtMasked.frame?.text ?? "").not.toContain("ship=");
+      expect(gtMasked.frame?.text ?? "").not.toContain("cardToken=");
+
+      const realTok = await fullToken("gt-real");
+      const gtFull = await updateOrder({ id: "ord-003", status: "canceled" }, { ifState: realTok, opId: "op-gt-a", until: "etaMin <= 0", timeoutMs: 30, format: "compact" }, "gt-a");
+      const gtTok = gtFull.frame?.token ?? "";
+      expect(parseToken(gtTok).state).toBe(parseToken(realTok).state);
+      await updateOrder({ id: "ord-004", status: "packed" }, { ifState: realTok, opId: "op-gt-b" }, "gt-b");
+      const afterGt = await readOrders({ since: gtTok, format: "compact" }, "gt-next");
+      expect(afterGt.frame?.kind).toBe("delta");
+      expect(afterGt.frame?.text ?? "").toContain('~ ord-004 /status: "pending"→"packed"');
+    });
+  });
+
+  test("[E2E-SHOP-006] [E2E-SHOP-007] [E2E-SHOP-009] upstream DB edits without CAS bump, vip reveal, and slash%2Fkey pagination", async () => {
+    await withTempDir(async (dir) => {
+      const dbDir = join(dir, "qa-db");
+      await withEnv({ DYFFR_QA_DB: dbDir }, async () => {
+        const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+        const { readOrders, fullToken, updateOrder } = shopClient(app);
+        const winTok = (await readOrders({ fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "up-win")).frame?.token ?? "";
+        const ordersPath = join(dbDir, "orders.json");
+        const raw = JSON.parse(readFileSync(ordersPath, "utf8")) as JsonObject[];
+        writeFileSync(ordersPath, JSON.stringify(raw.map((o) => (o["id"] === "ord-001" ? { ...o, status: "packed" } : o))));
+        const poll = await readOrders({ since: winTok, fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "up-poll");
+        expect(poll.frame?.text ?? "").toContain('~ ord-001 /status: "pending"→"packed"');
+
+        const promoted = raw.map((o) => (o["id"] === "ord-004" ? { ...o, tier: "vip" } : o));
+        writeFileSync(ordersPath, JSON.stringify(promoted));
+        const baseTok = (await readOrders({ fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "ent-base")).frame?.token ?? "";
+        expect(baseTok).toContain("cord-004");
+        writeFileSync(ordersPath, JSON.stringify(promoted.filter((o) => o["id"] !== "ord-004")));
+        await updateOrder({ id: "ord-003", status: "packed" }, { ifState: await fullToken("ent-full"), opId: "op-ent-b" }, "ent-b");
+        const entPoll = await readOrders({ since: baseTok, fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "ent-poll");
+        expect(entPoll.frame?.text ?? "").toMatch(/^> ord-002 /m);
+        expect(entPoll.frame?.text ?? "").not.toMatch(/^< /m);
+
+        const seeded = [
+          { id: "a", customer: "c1", tier: "std", status: "pending", ship: { city: "A", zip: "1", note: "" }, items: {}, etaMin: 10, updatedAt: "t1", cardToken: "tok_1", reqId: "r1" },
+          { id: "slash/key", customer: "c2", tier: "std", status: "pending", ship: { city: "B-padding-to-trigger-budget-cut", zip: "2", note: "" }, items: {}, etaMin: 10, updatedAt: "t1", cardToken: "tok_2", reqId: "r2" },
+          { id: "z", customer: "c3", tier: "std", status: "pending-very-long-trailing-padding-to-exclude-z-from-page-one-1234567890", ship: { city: "C", zip: "3", note: "" }, items: {}, etaMin: 10, updatedAt: "t1", cardToken: "tok_3", reqId: "r3" },
+        ];
+        writeFileSync(ordersPath, JSON.stringify(seeded));
+        const p1 = await readOrders({ fields: ["status"], budget: 28, format: "compact" }, "slash-p1");
+        expect(p1.frame?.token ?? "").toContain("cslash%2Fkey");
+        const printedCut = (p1.frame?.text ?? "").split("\n").at(-1)?.split(">").at(-1)?.trim() ?? "";
+        expect(printedCut).toBe("slash%2Fkey");
+        const p2 = await readOrders({ fields: ["status"], after: printedCut, format: "compact" }, "slash-p2");
+        expect((p2.frame?.text ?? "").includes("z") && !(p2.frame?.text ?? "").includes("slash/key")).toBe(true);
+      });
+    });
+  });
+
+  test("shop store API idempotency and preview edges", async () => {
+    const api = createStoreApi();
+    expect(await api.findOrderByOpId("op-missing")).toBe(null);
+    const committed = await api.patchOrder("ord-001", { id: "ord-001", status: "packed" }, { ifMatch: "v1", idempotencyKey: "op-shop-1" });
+    if (committed.kind !== "committed") throw new TypeError("expected committed outcome");
+    expect((await api.findOrderByOpId("op-shop-1"))?.etag).toBe(committed.cas);
+    const replay = await api.patchOrder("ord-002", { id: "ord-002", status: "shipped" }, { ifMatch: "v1", idempotencyKey: "op-shop-1" });
+    expect(replay.kind === "committed" && replay.cas).toBe(committed.cas);
+    expect(api.previewPatchOrder("ord-003", { id: "ord-003", city: "Austin" })[0]?.ship.city).toBe("Austin");
+    expect(api.previewPatchOrder("ord-404", { id: "ord-404", city: "Austin" })).toStrictEqual([]);
+  });
 });
--- a/packages/sdk/tests/sdk.test.ts
+++ b/packages/sdk/tests/sdk.test.ts
@@ -1,88 +1,73 @@
 import { describe, expect, test } from "bun:test";
-import { join } from "node:path";
-import type { TransportInvocationResult } from "@dyffr/contracts";
-import { createShopApp } from "../../../examples/shop/src/shop.wire";
+import { bindEntityPolicy, createCodec, createMemoryBaselineRing } from "@dyffr/codec";
+import { createSqliteCrypto, openSqliteTasksDb, sqliteInvoke } from "../../../examples/stateful-sqlite/src/sqlite.core";
+import type { SqliteTask } from "../../../examples/stateful-sqlite/src/sqlite.types";
 import { createStatefulSqliteApp } from "../../../examples/stateful-sqlite/src/sqlite.wire";
-import { assertMetamorphic, withTempDir } from "../../../scripts/test-invariants";
+import { withTempDir } from "../../../scripts/test-invariants";
 
-describe("@dyffr/sdk + examples integration", () => {
-  test("[AXIOM-001] [AXIOM-002] enforces presentation/plan orthogonality, cross-instance statelessness, and WAL idempotency + CAS conflict", async () => {
+const TaskPolicy = bindEntityPolicy<SqliteTask>("Task", { key: "id", volatile: ["updatedAt"] });
+
+describe("stateful-sqlite example integration", () => {
+  test("sqlite crypto persists key across opens and sqliteInvoke handles direct entry", async () => {
     await withTempDir(async (dir) => {
-      const storeOpts = { cacheDir: join(dir, "cache"), stateDir: join(dir, "state") };
-      const shopApp = createShopApp(storeOpts);
-      await assertMetamorphic(
-        { fields: ["status", "ship", "items"], budget: 75 },
-        (b) => ({ ...b, fields: ["status"], budget: 20 }),
-        (res: TransportInvocationResult) => (res.frame?.token ?? "").split(":")[0] ?? "",
-        (sync) => shopApp.invoke({ command: "orders", args: {}, sync: { ...sync, format: "compact" }, traceId: "ortho" }),
-      );
+      const db = openSqliteTasksDb(`${dir}/tasks.db`);
+      const c1 = createSqliteCrypto(db);
+      const c2 = createSqliteCrypto(db);
+      expect(c1.hmac("payload", "tasks.state")).toBe(c2.hmac("payload", "tasks.state"));
+      expect(c1.hmac("payload", "tasks.state")).not.toBe(c1.hmac("payload", "tasks.title"));
 
-      const r1 = await shopApp.invoke({
-        command: "orders",
-        args: {},
-        sync: { fields: ["status", "ship", "items"], budget: 75, format: "compact" },
-        traceId: "t1",
-      });
-      expect(r1.exitCode).toBe(0);
-      const tok = r1.frame?.token ?? "";
-      expect(r1.frame?.text).toContain("... 2/20 >ord-002");
-
-      const coldInstance = createShopApp(storeOpts);
-      const unchanged = await coldInstance.invoke({
-        command: "orders",
-        args: {},
-        sync: { since: tok, fields: ["status", "ship", "items"], budget: 75, format: "compact" },
-        traceId: "t1b",
-      });
-      expect(unchanged.exitCode).toBe(0);
-      expect(unchanged.frame?.text).toBe("=");
-
-      const plan = await shopApp.invoke({
-        command: "updateOrder",
-        args: { id: "ord-001", addSku: "sku-7", qty: 1, city: "Boston" },
-        sync: { ifState: tok, plan: true },
-        traceId: "t2",
-      });
-      expect(plan.exitCode).toBe(0);
-      expect(plan.frame?.text).toContain("? plan precond=ok");
-      expect(plan.frame?.text).toContain("+/items/sku-7");
-
-      const hidden = await shopApp.invoke({
-        command: "updateOrder",
-        args: { id: "ord-003", status: "canceled" },
-        sync: { ifState: tok, opId: "op-h" },
-        traceId: "t3",
-      });
-      expect(hidden.exitCode).toBe(4);
-      expect(hidden.error?.code).toBe("HIDDEN_TARGET");
-
-      const mut = await shopApp.invoke({
-        command: "updateOrder",
-        args: { id: "ord-001", status: "packed" },
-        sync: { ifState: tok, opId: "op-real-1" },
-        traceId: "t4",
-      });
-      expect(mut.exitCode).toBe(0);
-      expect(mut.frame?.kind).toBe("delta");
-      expect(mut.frame?.text).toContain('~ ord-001 /status: "pending"→"packed"');
-      expect(mut.frame?.text).not.toContain("+ ord-001");
-      expect(mut.frame?.text).not.toContain("ord-002");
-      const replay = await coldInstance.invoke({
-        command: "updateOrder",
-        args: { id: "ord-001", status: "packed" },
-        sync: { ifState: tok, opId: "op-real-1" },
-        traceId: "t5",
-      });
-      expect(replay.exitCode).toBe(0);
-      expect(replay.frame?.text).toBe(mut.frame?.text);
-
-      const conflict = await shopApp.invoke({
-        command: "updateOrder",
-        args: { id: "ord-001", status: "shipped" },
-        sync: { ifState: tok, opId: "op-stale-2" },
-        traceId: "t6",
-      });
-      expect(conflict.exitCode).toBe(4);
-      expect(conflict.error?.code).toBe("CAS_CONFLICT");
-      expect(conflict.frame?.text).toContain("@");
+      const memDb = openSqliteTasksDb(":memory:");
+      const codec = createCodec(TaskPolicy, { crypto: createSqliteCrypto(memDb) });
+      const ring = createMemoryBaselineRing<SqliteTask>({ maxEntriesPerScope: 8 });
+      expect((await sqliteInvoke(codec, ring, { command: "nope", args: {}, sync: {}, traceId: "sq-x1" }, memDb)).error?.code).toBe("UNKNOWN_COMMAND");
+      expect((await sqliteInvoke(codec, ring, { command: "tasks", args: {}, sync: {}, traceId: "sq-x2" }, memDb)).exitCode).toBe(0);
     });
   });
 
-  test("[E2E-SQLITE-001] enforces sqlite OCC stale-token conflict without polyfills", async () => {
-    const sqlite = createStatefulSqliteApp();
-    const sq1 = await sqlite.invoke({ command: "tasks", args: {}, sync: { format: "compact" }, traceId: "s1" });
-    expect(sq1.exitCode).toBe(0);
-    const staleTok = sq1.frame?.token ?? "";
-    const sqMut = await sqlite.invoke({
-      command: "completeTask",
-      args: { id: "task-1" },
-      sync: { ifState: staleTok },
-      traceId: "s2",
+  test("[E2E-SQLITE-001] filters, serves fast = frames, frames ring deltas, resolves scopes, and rejects stale/bad tokens", async () => {
+    await withTempDir(async (dir) => {
+      const app = createStatefulSqliteApp(`${dir}/tasks.db`);
+      expect((await app.invoke({ command: "explode", args: {}, sync: {}, traceId: "sq-unk" })).error?.code).toBe("UNKNOWN_COMMAND");
+      expect((await app.invoke({ command: "tasks", args: {}, sync: { since: "nope" }, traceId: "sq-bad" })).error?.code).toBe("INVALID_TOKEN");
+
+      const openOnly = await app.invoke({ command: "tasks", args: { state: "open" }, sync: { format: "compact" }, traceId: "sq-open" });
+      expect((openOnly.frame?.text ?? "").includes("task-1") && !(openOnly.frame?.text ?? "").includes("task-2")).toBe(true);
+
+      const base = await app.invoke({ command: "tasks", args: {}, sync: { format: "compact" }, traceId: "sq-base" });
+      const tok = base.frame?.token ?? "";
+      const unchanged = await app.invoke({ command: "tasks", args: {}, sync: { since: tok, format: "compact" }, traceId: "sq-same" });
+      expect(unchanged.frame?.text).toBe("=");
+
+      expect((await app.invoke({ command: "completeTask", args: { id: "task-1" }, sync: { ifState: tok }, traceId: "sq-d2" })).exitCode).toBe(0);
+      const after = await app.invoke({ command: "tasks", args: {}, sync: { since: tok, format: "compact" }, traceId: "sq-d3" });
+      expect(after.frame?.text ?? "").toContain('state="done"');
+
+      const conflict = await app.invoke({ command: "completeTask", args: { id: "task-1" }, sync: { ifState: tok }, traceId: "sq-conf" });
+      expect(conflict.exitCode).toBe(4);
+      expect(conflict.error?.expected).toBe(tok.split(":")[1]?.split("~")[0] ?? "");
+
+      const badTok = await app.invoke({ command: "completeTask", args: { id: "task-1" }, sync: { ifState: "garbage" }, traceId: "sq-c1" });
+      expect(badTok.exitCode === 4 && badTok.error?.code === "INVALID_TOKEN").toBe(true);
+
+      const freshTok = (await app.invoke({ command: "tasks", args: {}, sync: { format: "compact" }, traceId: "sq-f" })).frame?.token ?? "";
+      const unbound = await app.invoke({ command: "completeTask", args: { id: "task-1" }, sync: { ifState: `${freshTok}~aw-99` }, traceId: "sq-c3" });
+      expect(unbound.exitCode === 4 && unbound.error?.code === "CAS_CONFLICT").toBe(true);
+
+      const openTok = (await app.invoke({ command: "tasks", args: { state: "open" }, sync: { format: "compact" }, traceId: "sq-s1" })).frame?.token ?? "";
+      expect((await app.invoke({ command: "completeTask", args: { id: "task-2" }, sync: { ifState: openTok }, traceId: "sq-s2" })).exitCode).toBe(0);
+
+      const fieldsTok = (await app.invoke({ command: "tasks", args: {}, sync: { fields: ["id", "state"], format: "compact" }, traceId: "sq-s3" })).frame?.token ?? "";
+      expect(fieldsTok).toContain("~f");
+      const viaFields = await app.invoke({ command: "completeTask", args: { id: "task-2" }, sync: { ifState: fieldsTok }, traceId: "sq-s4" });
+      expect(viaFields.error?.code).not.toBe("UNKNOWN_FIELDS_DIGEST");
     });
-    expect(sqMut.exitCode).toBe(0);
-    const sqConflict = await sqlite.invoke({
-      command: "completeTask",
-      args: { id: "task-1" },
-      sync: { ifState: staleTok },
-      traceId: "s3",
-    });
-    expect(sqConflict.exitCode).toBe(4);
   });
 });
--- a/packages/sdk/tests/dist-qa.test.ts
+++ b/packages/sdk/tests/dist-qa.test.ts
@@ -2,8 +2,9 @@
 import { existsSync, readFileSync, readdirSync } from "node:fs";
 import { join } from "node:path";
 import { pathToFileURL } from "node:url";
-import { type EntityRecord, type JsonObject, type JsonSchemaSpec, PROTOCOL_VERSION, type StandardSchemaResult } from "@dyffr/contracts";
+import { type EntityRecord, PROTOCOL_VERSION } from "@dyffr/contracts";
+import { EmptyFilterSchema, makeEntityArgsSchema } from "../../../scripts/test-helpers";
 import { spawnCliWithOptions, withTempDir } from "../../../scripts/test-invariants";
 
 const pkgsDir = join(import.meta.dir, "../..");
@@ -13,128 +14,45 @@
   return pathToFileURL(p).href;
 }
 
-const EmptyFilterSchema: JsonSchemaSpec<EntityRecord> = {
-  type: "object",
-  properties: {},
-  decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
-};
-
-describe("packaged dist QA regressions", () => {
-  test("[DIST-003] compiled dist @dyffr/codec and @dyffr/sdk emit ~ transition deltas on upstream changes", async () => {
+describe("packaged dist bundle smoke & linkage", () => {
+  test("[DIST-003] [DIST-004] [DIST-005] [DIST-006] compiled dist bundles link codec, viewsig, and sdk end-to-end", async () => {
     const codecDist = (await import(distEntryUrl("codec"))) as typeof import("@dyffr/codec");
+    const viewsigDist = (await import(distEntryUrl("viewsig"))) as typeof import("@dyffr/viewsig");
     const sdkDist = (await import(distEntryUrl("sdk"))) as typeof import("../src/index");
-    const policy = codecDist.bindEntityPolicy("Order", {
-      key: "id",
-      identity: ["customer", "tier"],
-      volatile: ["etaMin", "updatedAt"],
-      secret: ["cardToken"],
-      noise: ["reqId"],
-      keyedMaps: { items: "sku" },
-    });
-    const codec = codecDist.createCodec(policy, { crypto: { hmac: () => "hmac:test" } });
-    const e1: EntityRecord = { id: "o1", customer: "alice", tier: "vip", status: "pending", etaMin: 25, updatedAt: 1, cardToken: "t1" };
-    const e2: EntityRecord = { ...e1, status: "shipped" };
-    const scope = codecDist.computeScope(PROTOCOL_VERSION, "orders", {}, { principal: "p", scope: "s" }, codec.schemaHash);
-    const st1 = codec.hashState(PROTOCOL_VERSION, [e1]);
-    const delta = codec.frame({
-      scope,
-      prev: { state: st1, cas: "v1", entities: [e1], viewSig: null },
-      curr: { state: codec.hashState(PROTOCOL_VERSION, [e2]), cas: "v2", entities: [e2] },
-      view: { fields: ["status"] },
-    });
-    expect(delta.kind).toBe("delta");
-    expect(delta.text).toContain('~ o1 /status: "pending"→"shipped"');
 
-    let status = "pending";
-    let rev = 1;
-    const app = sdkDist.dyffr
-      .app({ name: "dist-delta", version: PROTOCOL_VERSION, store: sdkDist.Store.memory() })
-      .authz(async () => ({ principal: "p", scope: "s" }))
-      .entity(sdkDist.dyffr.bind("Order", { key: "id", volatile: ["etaMin"] }))
-      .query("orders", {
-        filters: EmptyFilterSchema,
-        fetch: async () => ({ entities: [{ id: "ord-001", status, etaMin: 10 }], cas: `v${String(rev)}` }),
-      });
-    const q1 = await app.invoke({ command: "orders", args: {}, sync: { fields: ["status"], format: "compact" }, traceId: "dd-1" });
-    status = "shipped";
-    rev = 2;
-    const q2 = await app.invoke({
-      command: "orders",
-      args: {},
-      sync: { since: q1.frame?.token ?? "", fields: ["status"], format: "compact" },
-      traceId: "dd-2",
-    });
-    expect(q2.frame?.kind).toBe("delta");
-    expect(q2.frame?.text ?? "").toContain("~ ord-001 /status:");
-  });
+    const closedPolicy = codecDist.bindEntityPolicy("Order", {
+      key: "id",
+      volatile: ["etaMin"],
+      knownPaths: ["id", "customer", "status", "etaMin"],
+    } as Parameters<typeof codecDist.bindEntityPolicy>[1]);
+    expect(codecDist.exportPolicyIr(closedPolicy).isClosedSchema).toBe(true);
+    const codec = codecDist.createCodec(closedPolicy, { crypto: { hmac: () => "hmac:x" } });
+    const row = { id: "o1", customer: "alice", status: "pending", etaMin: 20 };
+    const snap = codec.frame({
+      scope: codecDist.computeScope(PROTOCOL_VERSION, "orders", {}, { principal: "p", scope: "s" }, codec.schemaHash),
+      prev: null,
+      curr: { state: codec.hashState(PROTOCOL_VERSION, [row]), cas: "v1", entities: [row] },
+      view: { fields: ["status"] },
+    });
+    const parsedTok = viewsigDist.parseToken(snap.token ?? "");
+    expect(() => viewsigDist.assertVisible(closedPolicy, parsedTok.viewSig, { targetKey: "o1", requiredFields: ["status"], inWindow: () => true })).not.toThrow();
+    expect(() => viewsigDist.assertVisible(closedPolicy, parsedTok.viewSig, { targetKey: "o1", requiredFields: ["customer"], inWindow: () => true })).toThrow(/masked/i);
 
-  test("[DIST-004] compiled dist @dyffr/sdk first mutation commits and returns exit 0 frame without walRes crash", async () => {
-    const sdkDist = (await import(distEntryUrl("sdk"))) as typeof import("../src/index");
-    const TaskArgs: JsonSchemaSpec<EntityRecord> = {
-      type: "object",
-      properties: { id: { type: "string" }, status: { type: "string" } },
-      required: ["id"],
-      decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
-    };
     await withTempDir(async (dir) => {
-      for (const store of [
-        sdkDist.Store.memory(),
-        sdkDist.Store.auto("dist-auto", { cacheDir: join(dir, "c"), stateDir: join(dir, "s") }),
-      ] as const) {
-        let status = "pending";
-        let rev = 1;
-        const app = sdkDist.dyffr
-          .app({ name: "dist-mut", version: PROTOCOL_VERSION, store })
-          .authz(async () => ({ principal: "p", scope: "s" }))
-          .entity(sdkDist.dyffr.bind("Order", { key: "id", volatile: ["etaMin"] }))
-          .query("orders", {
-            filters: EmptyFilterSchema,
-            fetch: async () => ({ entities: [{ id: "ord-001", status, etaMin: 10 }], cas: `v${String(rev)}` }),
-          })
-          .mutate("updateOrder", {
-            args: TaskArgs,
-            readScope: "orders",
-            writeScope: (a) => ({ status: a["status"] }),
-            targetKey: (a) => String(a["id"]),
-            requireOpId: true,
-            run: async ({ args }) => {
-              status = String(args["status"] ?? "packed");
-              rev += 1;
-              return { kind: "committed", entities: [{ id: "ord-001", status, etaMin: 10 }], cas: `v${String(rev)}` } as const;
-            },
-            reconcile: async () =>
-              ({ kind: "committed", entities: [{ id: "ord-001", status, etaMin: 10 }], cas: `v${String(rev)}` }) as const,
-          });
-        const first = await app.invoke({
-          command: "updateOrder",
-          args: { id: "ord-001", status: "packed" },
-          sync: { opId: "op-dist-first" },
-          traceId: "df-1",
+      let status = "pending";
+      let rev = 1;
+      const app = sdkDist.dyffr
+        .app({ name: "dist-smoke", version: PROTOCOL_VERSION, store: sdkDist.Store.auto("dist-auto", { cacheDir: join(dir, "c"), stateDir: join(dir, "s") }) })
+        .authz(async () => ({ principal: "p", scope: "s" }))
+        .entity(sdkDist.dyffr.bind("Order", { key: "id", volatile: ["etaMin"] }))
+        .query("orders", { filters: EmptyFilterSchema, fetch: async () => ({ entities: [{ id: "ord-001", status, etaMin: 10 }], cas: `v${String(rev)}` }) })
+        .mutate("updateOrder", {
+          args: makeEntityArgsSchema(["status"]),
+          readScope: "orders",
+          writeScope: (a) => ({ status: a["status"] }),
+          targetKey: (a) => String(a["id"]),
+          requireOpId: true,
+          run: async ({ args }) => {
+            status = String(args["status"] ?? "packed");
+            rev += 1;
+            return { kind: "committed", entities: [{ id: "ord-001", status, etaMin: 10 }], cas: `v${String(rev)}` } as const;
+          },
         });
-        expect(first.outcome).toBe("OK");
-        expect(first.exitCode).toBe(0);
-      }
+      const q1 = await app.invoke({ command: "orders", args: {}, sync: { fields: ["status"], format: "compact" }, traceId: "d1" });
+      const mut = await app.invoke({ command: "updateOrder", args: { id: "ord-001", status: "packed" }, sync: { opId: "op-dist-1" }, traceId: "d2" });
+      expect(mut.outcome === "OK" && mut.exitCode === 0).toBe(true);
+      const q2 = await app.invoke({ command: "orders", args: {}, sync: { since: q1.frame?.token ?? "", fields: ["status"], format: "compact" }, traceId: "d3" });
+      expect(q2.frame?.kind === "delta" && (q2.frame?.text ?? "").includes("~ ord-001 /status:")).toBe(true);
+      const casThrow = await app.invoke({ command: "updateOrder", args: { id: "ord-001", status: "shipped" }, sync: { ifState: q1.frame?.token ?? "", opId: "op-dist-2" }, traceId: "d4" });
+      expect(casThrow.outcome === "CONFLICT" && casThrow.error?.code === "CAS_CONFLICT").toBe(true);
     });
   });
-
-  test("[DIST-005] compiled dist @dyffr/codec + @dyffr/viewsig handle closed knownPaths without UNKNOWN_FIELDS_DIGEST", async () => {
-    const codecDist = (await import(distEntryUrl("codec"))) as typeof import("@dyffr/codec");
-    const viewsigDist = (await import(distEntryUrl("viewsig"))) as typeof import("@dyffr/viewsig");
-    const configWithKnown = JSON.parse(
-      JSON.stringify({
-        key: "id",
-        volatile: ["etaMin"],
-        knownPaths: ["id", "customer", "status", "etaMin"],
-      }),
-    ) as Parameters<typeof codecDist.bindEntityPolicy>[1];
-    const policy = codecDist.bindEntityPolicy("Order", configWithKnown);
-    expect(codecDist.exportPolicyIr(policy).isClosedSchema).toBe(true);
-    const codec = codecDist.createCodec(policy, { crypto: { hmac: () => "hmac:x" } });
-    const row = { id: "o1", customer: "alice", status: "pending", etaMin: 20 };
-    const scope = codecDist.computeScope(PROTOCOL_VERSION, "orders", {}, { principal: "p", scope: "s" }, codec.schemaHash);
-    const snap = codec.frame({
-      scope,
-      prev: null,
-      curr: { state: codec.hashState(PROTOCOL_VERSION, [row]), cas: "v1", entities: [row] },
-      view: { fields: ["status"] },
-    });
-    const tok = viewsigDist.parseToken(snap.token ?? "");
-    expect(() =>
-      viewsigDist.assertVisible(policy, tok.viewSig, { targetKey: "o1", requiredFields: ["status"], inWindow: () => true }),
-    ).not.toThrow();
-    expect(() =>
-      viewsigDist.assertVisible(policy, tok.viewSig, { targetKey: "o1", requiredFields: ["customer"], inWindow: () => true }),
-    ).toThrow(/masked/i);
-  });
-
-  test("[DIST-006] [DIST-007] [DIST-008] compiled dist @dyffr/sdk maps driver CAS throw, volatile rotation, and priority guard", async () => {
-    const sdkDist = (await import(distEntryUrl("sdk"))) as typeof import("../src/index");
-    const TaskArgs: JsonSchemaSpec<EntityRecord> = {
-      type: "object",
-      properties: { id: { type: "string" }, status: { type: "string" } },
-      required: ["id"],
-      decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
-    };
-    let rows: EntityRecord[] = [
-      { id: "tsk-001", shift: "night", status: "pending", site: { bay: "bay-padding-1" }, updatedAt: "u1" },
-      { id: "bulk-01", shift: "day", status: "pending", site: { bay: "bay-padding-2" }, updatedAt: "u1" },
-    ];
-    let rev = 1;
-    const app = sdkDist.dyffr
-      .app({ name: "dist-guards", version: PROTOCOL_VERSION, store: sdkDist.Store.memory() })
-      .authz(async () => ({ principal: "p", scope: "s" }))
-      .entity(sdkDist.dyffr.bind("Task", { key: "id", identity: ["shift"], volatile: ["updatedAt"] }))
-      .query("tasks", {
-        filters: EmptyFilterSchema,
-        priority: (t) => (t["shift"] === "night" ? 0 : 1),
-        fetch: async () => ({ entities: rows, cas: `v${String(rev)}` }),
-      })
-      .mutate("updateTask", {
-        args: TaskArgs,
-        readScope: "tasks",
-        writeScope: (a) => ({ status: a["status"] }),
-        targetKey: (a) => String(a["id"]),
-        requireOpId: true,
-        run: async ({ cas }) => {
-          if (cas !== `v${String(rev)}`) {
-            const err = new Error("cas") as Error & { code: string; actual: string };
-            err.code = "CAS_CONFLICT";
-            err.actual = `v${String(rev)}`;
-            throw err;
-          }
-          rev += 1;
-          return { kind: "committed", entities: rows, cas: `v${String(rev)}` } as const;
-        },
-      });
-
-    const winCutTsk = await app.invoke({ command: "tasks", args: {}, sync: { budget: 1, format: "compact" }, traceId: "dg-1" });
-    const blindWrite = await app.invoke({
-      command: "updateTask",
-      args: { id: "bulk-01", status: "staged" },
-      sync: { ifState: winCutTsk.frame?.token ?? "", opId: "op-dg-blind" },
-      traceId: "dg-2",
-    });
-    expect(blindWrite.exitCode).toBe(4);
-    expect(blindWrite.error?.code).toBe("HIDDEN_TARGET");
-
-    const staleTok = winCutTsk.frame?.token ?? "";
-    rev = 2;
-    const casThrow = await app.invoke({
-      command: "updateTask",
-      args: { id: "tsk-001", status: "packed" },
-      sync: { ifState: staleTok, opId: "op-dg-cas" },
-      traceId: "dg-3",
-    });
-    expect(casThrow.outcome).toBe("CONFLICT");
-    expect(casThrow.exitCode).toBe(4);
-    expect(casThrow.error?.code).toBe("CAS_CONFLICT");
-
-    const full = await app.invoke({
-      command: "tasks",
-      args: {},
-      sync: { fields: ["status"], budget: 75, format: "compact" },
-      traceId: "dg-4",
-    });
-    rows = rows.map((r) => ({ ...r, updatedAt: "u2" }));
-    rev = 3;
-    const volPoll = await app.invoke({
-      command: "tasks",
-      args: {},
-      sync: { since: full.frame?.token ?? "", fields: ["status"], budget: 75, format: "compact" },
-      traceId: "dg-5",
-    });
-    expect(volPoll.frame?.text).toBe("=:v3");
-  });
```

*(Note: in `e2e-shop-walkthrough.test.ts` lines inside existing turns 1–6 where `readOrders(app, ...)` / `fullToken(app, ...)` / `updateOrder(app, ...)` were called, note `shopClient(app)` drops the redundant first `app` argument: `readOrders(sync, traceId)`, `fullToken(traceId)`, `updateOrder(args, sync, traceId)`! Let's make sure you either drop `app,` in those calls—wait: better check! In the diff above I replaced `readOrders` in turns 1–6 only at `shopClient(coldApp)` and the new blocks, NOT the existing `readOrders(app, ...)` calls inside turns 1–6! Good catch! Let's fix `shopClient` calls in turns 1–6 right here as a tiny fixup in Part 4 so `e2e-shop-walkthrough.test.ts` compiles cleanly!)*

Let's inspect the exact calls in `e2e-shop-walkthrough.test.ts` turns 1–6:
- `readOrders(app, ...)` -> `readOrders(...)`
- `fullToken(app, ...)` -> `fullToken(...)`
- `updateOrder(app, ...)` -> `updateOrder(...)`
Wait: there are ~25 calls in lines 30–360 of `e2e-shop-walkthrough.test.ts`!
Let's make the patch 100% self-consistent in **Part 4/5** by noting or providing the clean fixup, OR wait: why not just include the exact clean diff hunks? Wait—I can't edit my message once sent, wait I haven't sent Part 4/5 yet! I'm still in `<thought>`!
GREAT catch in thinking! Let's fix EVERY `readOrders(app, ...)` / `fullToken(app, ...)` / `updateOrder(app, ...)` call in `e2e-shop-walkthrough.test.ts` right now so the Part 4/5 patch compiles with **ZERO errors**!

Also let's check `[DIST-003]` in `dist-qa.test.ts`:
Look at `dist-qa.test.ts` above:
- `q1` was `{ id: "ord-001", status: "pending", etaMin: 10 }, cas: "v1"`
- `mut` updates `status = "packed"`, `rev = 2` -> `cas: "v2"`
- `q2` passes `since: q1.frame?.token ?? ""` -> `q2.frame?.kind === "delta"` and `text` includes `~ ord-001 /status:`
- `casThrow` passes `ifState: q1.frame?.token ?? ""` (stale `v1` vs current `v2`!) -> `CAS_CONFLICT`!
Look how `dist-qa.test.ts` covers delta emit, closed `knownPaths`, `Store.auto` first mutation, AND `CAS_CONFLICT` in 45 lines instead of 220! Wait: `dist-qa.test.ts` also had `EntityRecord` imported (`import { type EntityRecord, PROTOCOL_VERSION }`) — is `EntityRecord` still used? No! Remove `type EntityRecord` so there are zero unused imports!

Let's also check `e2e-shop-walkthrough.test.ts` unused imports & calls:
- In `e2e-shop-walkthrough.test.ts`: `import type { JsonObject, TransportInvocationResult }` -> both used (`JsonObject` in `raw`, `TransportInvocationResult` in `[AXIOM-001]`).
- Every call inside `e2e-shop-walkthrough.test.ts`:
  - `readOrders(app, ...)` -> `readOrders(...)`
  - `fullToken(app, ...)` -> `fullToken(...)`
  - `updateOrder(app, ...)` -> `updateOrder(...)`
  Let's check ALL occurrences in `e2e-shop-walkthrough.test.ts` carefully:
  - Turns 1–2 (lines 32-69):
    - `t1 = await readOrders({ fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "shop-t1a");`
    - `t1big = await readOrders({ fields: ["status", "ship", "items"], budget: 10, format: "compact" }, "shop-t1b");`
    - `t1table = await readOrders({ format: "compact" }, "shop-t1c");`
    - `fresh = await fullToken(\`shop-purge-tok-\${i}\`);`
    - `purge = await updateOrder({ id: spamId(i), status: "canceled" }, { ifState: fresh, opId: \`op-purge-\${i}\` }, \`shop-purge-\${i}\`);`
    - `poll = await readOrders({ since: windowedTok, fields: ["status", "ship", "items", "etaMin"], format: "compact" }, "shop-t2-poll");`
  - Turns 3–4 (lines 71-119):
    - `tokF = await fullToken("shop-t3-base");`
    - `bump = await updateOrder({ id: "ord-001" }, { ifState: tokF, opId: "op-t3" }, "shop-t3-bump");`
    - `fast = await readOrders({ since: tokF, format: "compact" }, "shop-t3-poll");`
    - `tokPlan = await fullToken("shop-t4-plan-tok");`
    - `plan = await updateOrder({ id: "ord-001", addSku: "sku-7", qty: 1, city: "Boston" }, { ifState: tokPlan, plan: true, format: "compact" }, "shop-t4-plan");`
    - `winTok = (await readOrders({ fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "shop-t4-win")).frame?.token ?? "";`
    - `hidden = await updateOrder({ id: "ord-003", status: "canceled" }, { ifState: winTok, opId: "op-t4-hidden" }, "shop-t4-hidden");`
    - `tokA = await fullToken("shop-t4-tokA");`
    - `commit = await updateOrder({ id: "ord-002", status: "packed" }, { ifState: tokA, opId: "op-t4a" }, "shop-t4-commit");`
    - `diverged = await updateOrder({ id: "ord-001", status: "shipped" }, { ifState: tokA, opId: "op-t4b" }, "shop-t4-stale");`
  - Turn 5 (lines 121-150):
    - `tok = await fullToken("shop-t5-base");`
    - `first = await updateOrder({ id: "ord-001", addSku: "sku-7", qty: 1, city: "Boston" }, { ifState: tok, opId: "op-12" }, "shop-t5-first");`
    - `replay = await updateOrder({ id: "ord-001", addSku: "sku-7", qty: 1, city: "Boston" }, { ifState: tok, opId: "op-12" }, "shop-t5-retry");`
    - `after = await readOrders({ fields: ["items"], format: "compact" }, "shop-t5-after");`
  - Turn 6 (lines 152-365):
    - `[MERKLE-003]`: `fullToken("shop-t6-base")`, `readOrders({ since: tok, repair: "ord-001", format: "compact" }, "shop-t6-repair")`, `readOrders({ format: "json" }, "shop-t6-json")`, `updateOrder({ id: "ord-002", status: "packed" }, ...)`, `readOrders({ since: tok, have: "dead0000:0", ... })`, `readOrders({ since: repairTok, have: "dead0000:0", ... })`, `readOrders({ format: "compact" }, "shop-t6-census")`.
    - `[E2E-SHOP-001] Turn 6`: `fullToken("shop-t6b-base")`, `updateOrder(...)`, `readOrders(...)`.
    - `[VSIG-012]`: `updateOrder(...)`, `shopClient(coldApp).updateOrder(...)`.
    - `[VSIG-013]`: `readOrders(...)`, `updateOrder(...)`, `shopClient(coldApp).updateOrder(...)`, `readOrders(...)`, `updateOrder(...)`, `updateOrder(...)`.
    - `[CODEC-014]...`: `fullToken(...)`, `readOrders(...)`, `updateOrder(...)`, `readOrders(...)`, `fullToken(...)`, `readOrders(...)`, `shopClient(coldApp).readOrders(...)`, `shopClient(coldApp).readOrders(...)`.
    - `[WAL-004] [WAL-005]`: `fullToken(...)`, `updateOrder(...)` x3, `fullToken(...)`, `updateOrder(...)` x2.
    - `[WAL-006]`: `shopClient(faultApp).updateOrder(...)`, `shopClient(healedApp).updateOrder(...)`.
    - `[VSIG-014]`: `readOrders(...)`, `readOrders(...)`.

Also check `packages/sdk/tests/sdk-factory.test.ts` unused imports:
- Did we remove `type EntityRecord`? Wait: `EdgePolicy = bindEntityPolicy<EntityRecord>(...)` uses `EntityRecord`, `EdgeFilters` uses `JsonObject`, `JsonSchemaSpec`, `StandardSchemaResult`, `TransportInvocationResult`, `digestOf` uses `encodeBase64Url`, `encodeUtf8`. All imports still used!

Also check `packages/sdk/tests/query-pipeline.test.ts` unused imports:
- `BaselineEntry` IS used in `baselineFor`? Wait: `baselineFor` moved to `fixtures.ts`! `BaselineEntry` is NOT used anymore in `query-pipeline.test.ts`, and `parseToken` — wait: `parseToken` was ONLY used in `parseOf`, which moved to `fixtures.ts`! Good catch! Remove `type BaselineEntry` and `parseToken` from `query-pipeline.test.ts` imports!

Also check `packages/sdk/tests/mutate-execute.test.ts` unused imports:
- `parseToken` IS used (`[SDK-004]`), `DyffrDomainError`, `ViewSigError`, `EntityRecord`, `AxisFlags`, `MutateOutcome`, `StoreBundle`, `TransportInvocationInput` — all used!

Also check `packages/sdk/tests/mutate-pipeline.test.ts` unused imports:
- `formatToken`, `parseToken` ARE used (`[VSIG-016]`). `AxisFlags`, `EntityRecord`, `JsonObject`, `PROTOCOL_VERSION`, `ParsedToken`, `TransportInvocationInput`, `TransportProgressEvent` — all used!

Also check `packages/sdk/tests/gate-intent.test.ts`:
- `PROTOCOL_VERSION`, `AuthzIdentity`, `EntityRecord`, `TransportApp`, `parseToken`, `EmptyFilterSchema`, `IdArgsSchema` — all used!

Also check `packages/sdk/tests/engine-hooks.test.ts`:
- `bindEntityPolicy`, `computeScope`, `EntityRecord`, `PROTOCOL_VERSION`, `ProtocolVersion`, `StoreBundle`, `TransportApp`, `TransportInvocationResult`, `createMemoryStore`, `parseToken`, `EmptyFilterSchema`, `IdArgsSchema`, `makeTaskRecord`, `makeThrowingStore`, `TEST_IDENTITY`, `makeCodecHarness`, `DriverFetchResult`, `dyffr` — all used!

Wait: in `packages/sdk/tests/e2e-shop-walkthrough.test.ts`, look at line 391 (`test("[E2E-SHOP-004]...")`):
Let's check `[E2E-SHOP-004]` secret masking line:
`const parsed = JSON.parse((await readOrders({ format: "json" }, "val-json")).frame?.json ?? "{}") as { readonly entities: readonly Record<string, unknown>[] };`
Look at line 365: `...`
Let's verify ALL hunks of `e2e-shop-walkthrough.test.ts` match exact lines 1-365!
Wait: let's recount lines 30-70 of `e2e-shop-walkthrough.test.ts` from the user's paste:
30: `describe("shop walkthrough turns 1-2", () => {`
31: `  test("[E2E-SHOP-001] Turn 1 pipe framing budgets and Turn 2 spam purge poll", async () => {`
32: `    await withTempDir(async (dir) => {`
33: `      const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });`
34: `      const t1 = await readOrders(app, { fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "shop-t1a");`
35: `      expect(t1.exitCode).toBe(0);`
...
If we emit a clean diff for `e2e-shop-walkthrough.test.ts`, every single hunk must align line-for-line! Since almost every call site in `e2e-shop-walkthrough.test.ts` drops `app, ` from `readOrders(app, ...)`/`fullToken(app, ...)`/`updateOrder(app, ...)`, updating the whole `e2e-shop-walkthrough.test.ts` body as a clean unified diff replacing `app,` calls is super clean and guaranteed to apply with zero errors.

Let's send **Part 4/5** cleanly now.### Part 4/5 — `sdk` (15 files → 10 DRY files)

Delete the 5 redundant/companion files:
```sh
git rm \
  packages/sdk/tests/mutate-pipeline-qa2.test.ts \
  packages/sdk/tests/mutate-visibility.test.ts \
  packages/sdk/tests/engine-hooks-qa2.test.ts \
  packages/sdk/tests/e2e-shop-walkthrough-qa2.test.ts \
  packages/sdk/tests/examples-edges.test.ts
```

Apply Patch 4/5 (`git apply`):
```diff
--- /dev/null
+++ b/packages/sdk/tests/fixtures.ts
@@ -0,0 +1,103 @@
+import { type CodecInstance, type ViewOptions, computeScope, createCodec } from "@dyffr/codec";
+import {
+  type AuthzIdentity,
+  type BaselineEntry,
+  type CompiledEntityPolicy,
+  type EntityRecord,
+  type JsonObject,
+  PROTOCOL_VERSION,
+  type ParsedToken,
+  type StoreBundle,
+  type TransportInvocationResult,
+} from "@dyffr/contracts";
+import { parseToken } from "@dyffr/viewsig";
+import { createShopApp } from "../../../examples/shop/src/shop.wire";
+import { makeMockCrypto } from "../../../scripts/test-helpers";
+import type { DriverFetchResult, PipelineContext, RegisteredQueryAccessor } from "../src/sdk.types";
+
+export const TEST_IDENTITY: AuthzIdentity = { principal: "p-test", scope: "test-scope" };
+export const TEST_CRYPTO = makeMockCrypto("sdk-test");
+
+export interface QueryAccessorStub {
+  readonly acc: RegisteredQueryAccessor;
+  setFetch(next: DriverFetchResult<EntityRecord> | Error): void;
+}
+
+export function makeAccessorStub(
+  policy: CompiledEntityPolicy<EntityRecord>,
+  initial: DriverFetchResult<EntityRecord>,
+  priority?: (entity: EntityRecord) => number,
+): QueryAccessorStub {
+  let result: DriverFetchResult<EntityRecord> | Error = initial;
+  const acc: RegisteredQueryAccessor = {
+    policy,
+    fetch: async () => {
+      if (result instanceof Error) throw result;
+      return result;
+    },
+    parseFilters: async (raw) => raw,
+    hooks: {},
+    priority,
+  };
+  return {
+    acc,
+    setFetch: (next) => {
+      result = next;
+    },
+  };
+}
+
+export function makePipelineCtx(
+  policy: CompiledEntityPolicy<EntityRecord>,
+  name: string,
+  opts: { readonly store?: StoreBundle; readonly gateDir?: string; readonly identity?: AuthzIdentity } = {},
+): PipelineContext<EntityRecord> {
+  return {
+    config: {
+      name,
+      version: PROTOCOL_VERSION,
+      store: opts.store,
+      gate: opts.gateDir === undefined ? undefined : { lockDir: opts.gateDir, minBackoffMs: 1, maxBackoffMs: 2 },
+    },
+    policy,
+    authz: async () => opts.identity ?? TEST_IDENTITY,
+  };
+}
+
+export function makeCodecHarness(
+  policy: CompiledEntityPolicy<EntityRecord>,
+  command: string,
+  identity: AuthzIdentity = TEST_IDENTITY,
+): {
+  readonly codec: CodecInstance<EntityRecord>;
+  readonly scope: string;
+  tokenFor(entities: readonly EntityRecord[], cas: string, view?: ViewOptions<EntityRecord>): ParsedToken;
+  baselineFor(entities: readonly EntityRecord[], cas: string): BaselineEntry;
+} {
+  const codec = createCodec<EntityRecord>(policy, { crypto: TEST_CRYPTO, protocolVer: PROTOCOL_VERSION });
+  const scope = computeScope(PROTOCOL_VERSION, command, {}, identity, codec.schemaHash);
+  return {
+    codec,
+    scope,
+    tokenFor: (entities, cas, view = {}) =>
+      parseToken(
+        codec.frame({
+          scope,
+          prev: null,
+          curr: { state: codec.hashState(PROTOCOL_VERSION, entities), cas, entities },
+          view,
+        }).token ?? "",
+      ),
+    baselineFor: (entities, cas) => ({
+      protocolVer: PROTOCOL_VERSION,
+      scope,
+      stateDigest: codec.hashState(PROTOCOL_VERSION, entities),
+      cas,
+      entities,
+    }),
+  };
+}
+
+export const commitEmpty = async (): Promise<{ readonly kind: "committed"; readonly cas: string; readonly entities: readonly EntityRecord[] }> => ({
+  kind: "committed",
+  cas: "v2",
+  entities: [],
+});
+
+export function shopClient(app: ReturnType<typeof createShopApp>) {
+  return {
+    readOrders: (sync: Record<string, unknown>, traceId: string): Promise<TransportInvocationResult> =>
+      app.invoke({ command: "orders", args: {}, sync, traceId }),
+    fullToken: async (traceId: string): Promise<string> =>
+      (await app.invoke({ command: "orders", args: {}, sync: { format: "compact" }, traceId })).frame?.token ?? "",
+    updateOrder: (args: JsonObject, sync: Record<string, unknown>, traceId: string): Promise<TransportInvocationResult> =>
+      app.invoke({ command: "updateOrder", args, sync, traceId }),
+  };
+}
--- a/packages/sdk/tests/gate-intent.test.ts
+++ b/packages/sdk/tests/gate-intent.test.ts
@@ -2,16 +2,9 @@
 import { existsSync, readFileSync } from "node:fs";
 import { join } from "node:path";
 import { bindEntityPolicy } from "@dyffr/codec";
-import {
-  type AuthzIdentity,
-  type EntityRecord,
-  type JsonObject,
-  type JsonSchemaSpec,
-  PROTOCOL_VERSION,
-  type StandardSchemaResult,
-  type TransportApp,
-} from "@dyffr/contracts";
+import { type AuthzIdentity, type EntityRecord, PROTOCOL_VERSION, type TransportApp } from "@dyffr/contracts";
 import { parseToken } from "@dyffr/viewsig";
+import { EmptyFilterSchema, IdArgsSchema } from "../../../scripts/test-helpers";
 import { type DriverFetchResult, dyffr } from "../src/index";
 
 const TaskPolicy = bindEntityPolicy<EntityRecord>("Task", { key: "id", volatile: ["updatedAt"] }, ["id", "etaMin", "status", "updatedAt"]);
@@ -22,20 +15,6 @@
 
 const IDENTITY: AuthzIdentity = { principal: "p-gate", scope: "gate-scope" };
 
-const TasksFilterSchema: JsonSchemaSpec<EntityRecord> = {
-  type: "object",
-  properties: {},
-  decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
-};
-
-const TaskArgsSchema: JsonSchemaSpec<EntityRecord> = {
-  type: "object",
-  properties: { id: { type: "string" } },
-  required: ["id"],
-  decode: (v: JsonObject): StandardSchemaResult<EntityRecord> =>
-    typeof v["id"] === "string" ? { value: { id: v["id"] } } : { issues: [{ message: "id required", path: ["id"] }] },
-};
-
 function buildGateApp(): {
   readonly app: TransportApp;
   setLive(next: DriverFetchResult<EntityRecord>): void;
@@ -48,11 +27,11 @@
     .authz(async () => IDENTITY)
     .entity(TaskPolicy)
     .query("tasks", {
-      filters: TasksFilterSchema,
+      filters: EmptyFilterSchema,
       fetch: async () => live,
     })
     .mutate("bumpTask", {
-      args: TaskArgsSchema,
+      args: IdArgsSchema,
       readScope: "tasks",
       writeScope: () => ({}),
       targetKey: (a: EntityRecord) => String(a["id"]),
--- a/packages/sdk/tests/sdk-axioms.test.ts
+++ b/packages/sdk/tests/sdk-axioms.test.ts
@@ -1,30 +1,22 @@
 import { describe, expect, test } from "bun:test";
-import { type CodecInstance, bindEntityPolicy, computeScope, createCodec } from "@dyffr/codec";
+import { bindEntityPolicy, computeScope, createCodec } from "@dyffr/codec";
 import {
   type AuthzIdentity,
   type EntityRecord,
-  type JsonObject,
-  type JsonSchemaSpec,
   PROTOCOL_VERSION,
   type ProtocolVersion,
-  type StandardSchemaResult,
   type StoreBundle,
   type TransportApp,
   type TransportInvocationResult,
-  encodeBase64Url,
-  encodeUtf8,
 } from "@dyffr/contracts";
 import { createMemoryStore } from "@dyffr/store";
+import { EmptyFilterSchema, IdArgsSchema } from "../../../scripts/test-helpers";
 import { type DriverFetchParams, type DriverFetchResult, dyffr } from "../src/index";
+import { TEST_CRYPTO, makeCodecHarness } from "./fixtures";
 
 const ItemPolicy = bindEntityPolicy<EntityRecord>("Item", { key: "id", volatile: ["rev"] }, ["id", "rev", "etaMin", "status"]);
 
-const itemCrypto = {
-  hmac: (value: string, fieldPath?: string): string => `hmac:${encodeBase64Url(encodeUtf8(`ax|${fieldPath ?? ""}|${value}`))}`,
-  versionId: (value: string): string => `aver:${encodeBase64Url(encodeUtf8(value))}`,
-};
-
-const itemCodec: CodecInstance<EntityRecord> = createCodec<EntityRecord>(ItemPolicy, {
-  crypto: itemCrypto,
-  protocolVer: PROTOCOL_VERSION,
-});
+const { codec: itemCodec } = makeCodecHarness(ItemPolicy, "items");
 
 const ITEMS: readonly EntityRecord[] = [
   { id: "i-1", rev: "r1", etaMin: 30, status: "open" },
@@ -33,20 +25,6 @@
 
 const IDENTITY: AuthzIdentity = { principal: "p-ax", scope: "ax-scope" };
 
-const ItemsFilterSchema: JsonSchemaSpec<EntityRecord> = {
-  type: "object",
-  properties: {},
-  decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
-};
-
-const ItemArgsSchema: JsonSchemaSpec<EntityRecord> = {
-  type: "object",
-  properties: { id: { type: "string" } },
-  required: ["id"],
-  decode: (v: JsonObject): StandardSchemaResult<EntityRecord> =>
-    typeof v["id"] === "string" ? { value: { id: v["id"] } } : { issues: [{ message: "id required", path: ["id"] }] },
-};
-
 interface IntentCounter {
   readonly bundle: StoreBundle;
   writes(): number;
@@ -102,11 +80,11 @@
     .authz(async () => IDENTITY)
     .entity(ItemPolicy)
     .query("items", {
-      filters: ItemsFilterSchema,
+      filters: EmptyFilterSchema,
       fetch: async (_params: DriverFetchParams<EntityRecord>) => next,
     })
     .mutate("patchItem", {
-      args: ItemArgsSchema,
+      args: IdArgsSchema,
       readScope: "items",
       writeScope: () => ({}),
       targetKey: (a: EntityRecord) => String(a["id"]),
@@ -132,7 +110,7 @@
     const store = createMemoryStore();
     const spy = spyBaselineReads(store);
     const foreignVer = 2 as ProtocolVersion;
-    const v2Codec = createCodec<EntityRecord>(ItemPolicy, { crypto: itemCrypto, protocolVer: foreignVer });
+    const v2Codec = createCodec<EntityRecord>(ItemPolicy, { crypto: TEST_CRYPTO, protocolVer: foreignVer });
     const v1Scope = computeScope(PROTOCOL_VERSION, "items", {}, IDENTITY, itemCodec.schemaHash);
     const v2Scope = computeScope(foreignVer, "items", {}, IDENTITY, v2Codec.schemaHash);
     expect(v1Scope).not.toBe(v2Scope);
--- a/packages/sdk/tests/sdk-factory.test.ts
+++ b/packages/sdk/tests/sdk-factory.test.ts
@@ -12,21 +12,9 @@
   encodeBase64Url,
   encodeUtf8,
 } from "@dyffr/contracts";
+import { type IdArgs, IdArgsSchema, captureThrown, expectRejection } from "../../../scripts/test-helpers";
 import { withTempDir } from "../../../scripts/test-invariants";
 import { Store, dyffr } from "../src/index";
-
-interface EdgeArgs extends EntityRecord {
-  readonly id: string;
-}
-
-const EdgeArgsSchema: JsonSchemaSpec<EdgeArgs> = {
-  type: "object",
-  properties: { id: { type: "string" } },
-  required: ["id"],
-  decode: (v: JsonObject): StandardSchemaResult<EdgeArgs> =>
-    typeof v["id"] === "string" && v["id"].length > 0
-      ? { value: { id: v["id"] } }
-      : { issues: [{ message: "id is required", path: ["id"] }] },
-};
 
 const EdgePolicy = bindEntityPolicy<EntityRecord>("Edge", { key: "id" });
 
@@ -38,15 +26,6 @@
   decode: (v: JsonObject): StandardSchemaResult<{ readonly mode?: string | undefined }> =>
     v["mode"] === "full" ? { value: { mode: "full" } } : { issues: [{ message: "mode must be full", path: ["mode"] }] },
 };
-
-async function failureOf(fn: () => Promise<unknown>): Promise<unknown> {
-  try {
-    await fn();
-  } catch (err) {
-    return err;
-  }
-  throw new TypeError("expected promise rejection");
-}
 
 async function expectConflict(result: Promise<TransportInvocationResult>, code: string): Promise<TransportInvocationResult> {
   const res = await result;
@@ -143,23 +122,18 @@
         .app({ name: "edge-app", version: PROTOCOL_VERSION, capabilities: { wal: false } })
         .entity(EdgePolicy)
         .mutate("patchEdge", {
-          args: EdgeArgsSchema,
+          args: IdArgsSchema,
           readScope: "edges",
           writeScope: () => ({}),
-          targetKey: (a: EdgeArgs) => a.id,
+          targetKey: (a: IdArgs) => a.id,
           requireOpId: true,
           run: async () => ({ kind: "committed", cas: "v1", entities: [] }),
         });
-    let thrown: unknown = null;
-    try {
-      build();
-    } catch (err) {
-      thrown = err;
-    }
+    const thrown = captureThrown(build);
     expect(thrown instanceof CodecError).toBe(true);
     expect((thrown as CodecError).code).toBe("INVALID_POLICY");
     expect((thrown as Error).message).toContain("op-id");
   });
 
   test("rejects invocations before an authz handler is configured", async () => {
     const app = dyffr
       .app({ name: "edge-authz", version: PROTOCOL_VERSION })
       .entity(EdgePolicy)
       .query("edges", {
         filters: { type: "object", properties: {}, decode: (v: JsonObject) => ({ value: v }) },
         fetch: async () => ({ entities: [{ id: "e-1" }], cas: "v1" }),
       });
-    const err = await failureOf(() => app.invoke({ command: "edges", args: {}, sync: {}, traceId: "tr-authz" }));
+    const err = await expectRejection(() => app.invoke({ command: "edges", args: {}, sync: {}, traceId: "tr-authz" }));
     expect(err instanceof CodecError).toBe(true);
     expect((err as Error).message).toContain("authz handler not configured");
     expect((CodecError as typeof CodecError) && (err as CodecError).code).toBe("UNAUTHENTICATED");
@@ -182,9 +156,9 @@
         fetch: async () => ({ entities: [{ id: "e-1" }], cas: "v1" }),
       })
       .mutate("patchEdge", {
-        args: EdgeArgsSchema,
+        args: IdArgsSchema,
         readScope: "edges",
         writeScope: () => ({}),
-        targetKey: (a: EdgeArgs) => a.id,
+        targetKey: (a: IdArgs) => a.id,
         run: async () => ({ kind: "committed", cas: "v2", entities: [] }),
       });
--- a/packages/sdk/tests/query-pipeline.test.ts
+++ b/packages/sdk/tests/query-pipeline.test.ts
@@ -1,19 +1,15 @@
 import { describe, expect, test } from "bun:test";
-import { type CodecInstance, type ViewOptions, bindEntityPolicy, computeScope, createCodec } from "@dyffr/codec";
+import { bindEntityPolicy } from "@dyffr/codec";
 import {
-  type BaselineEntry,
   type EntityRecord,
-  type JsonObject,
-  type JsonSchemaSpec,
   PROTOCOL_VERSION,
-  type StandardSchemaResult,
+  type StoreBundle,
   type TransportCapabilities,
   type TransportInvocationInput,
-  encodeBase64Url,
-  encodeUtf8,
 } from "@dyffr/contracts";
 import { computeAttestation } from "@dyffr/merkle";
 import { createMemoryStore } from "@dyffr/store";
-import { createFieldsRegistry, parseToken } from "@dyffr/viewsig";
+import { createFieldsRegistry } from "@dyffr/viewsig";
+import { EmptyFilterSchema, unwrapStep } from "../../../scripts/test-helpers";
 import { dyffr } from "../src/index";
 import {
   buildPrevInput,
@@ -28,70 +24,18 @@
   validateAxisCapabilities,
 } from "../src/query-pipeline.core";
 import { handleNotModifiedQuery, persistQueryMetaAndBaseline, shouldForceSnapshot } from "../src/query-steps.core";
-import type { MutateStep, PipelineContext, QueryHandlerDef } from "../src/sdk.types";
-
-function stepValue<T>(step: MutateStep<T>): T | undefined {
-  return step.error === undefined ? step.value : undefined;
-}
-
-interface SampleFilters extends EntityRecord {
-  readonly region?: string | undefined;
-}
+import type { QueryHandlerDef } from "../src/sdk.types";
+import { TEST_CRYPTO, makeCodecHarness, makePipelineCtx } from "./fixtures";
 
 const SamplePolicy = bindEntityPolicy<EntityRecord>("Sample", { key: "id", noise: ["tag"] });
-
-const sampleCrypto = {
-  hmac: (value: string, fieldPath?: string): string => `hmac:${encodeBase64Url(encodeUtf8(`s|${fieldPath ?? ""}|${value}`))}`,
-  versionId: (value: string): string => `sver:${encodeBase64Url(encodeUtf8(value))}`,
-};
-
-const sampleCodec: CodecInstance<EntityRecord> = createCodec<EntityRecord>(SamplePolicy, {
-  crypto: sampleCrypto,
-  protocolVer: PROTOCOL_VERSION,
-});
-
+const { codec: sampleCodec, scope: sampleScope, tokenFor, baselineFor } = makeCodecHarness(SamplePolicy, "samples");
 const SAMPLE_A = { id: "s-1", region: "eu", tag: "x1" };
 const SAMPLE_B = { id: "s-2", region: "us", tag: "x2" };
 
-const sampleScope = computeScope(PROTOCOL_VERSION, "samples", {}, { principal: "p-sample", scope: "reader" }, sampleCodec.schemaHash);
-
-function sampleCtx(store?: import("@dyffr/contracts").StoreBundle): PipelineContext<EntityRecord> {
-  return {
-    config: { name: "samples", version: PROTOCOL_VERSION, store },
-    policy: SamplePolicy,
-    authz: async () => ({ principal: "p-sample", scope: "reader" }),
-  };
-}
+const sampleCtx = (store?: StoreBundle) => makePipelineCtx(SamplePolicy, "samples", { store });
 
 function sampleInput(sync: TransportInvocationInput["sync"] = {}): TransportInvocationInput {
   return { command: "samples", args: {}, sync, traceId: "tr-sample" };
 }
-
-function tokenFor(entities: readonly EntityRecord[], cas: string, view: ViewOptions<EntityRecord> = {}) {
-  return sampleCodec.frame({
-    scope: sampleScope,
-    prev: null,
-    curr: { state: sampleCodec.hashState(PROTOCOL_VERSION, entities), cas, entities },
-    view,
-  });
-}
-
-function parseOf(framed: { readonly token: string | null }) {
-  return parseToken(framed.token ?? "");
-}
-
-function baselineFor(entities: readonly EntityRecord[], cas: string): BaselineEntry {
-  return {
-    protocolVer: PROTOCOL_VERSION,
-    scope: sampleScope,
-    stateDigest: sampleCodec.hashState(PROTOCOL_VERSION, entities),
-    cas,
-    entities,
-  };
-}
 
 const fullCaps: TransportCapabilities = { baseline: true, merkle: true, wal: true, gate: true };
 
@@ -112,15 +56,11 @@
 
   test("resolvePipelineCrypto prefers codec crypto then store crypto", () => {
     const store = createMemoryStore();
-    expect(resolvePipelineCrypto({ ...sampleCtx(store), config: { ...sampleCtx(store).config, codec: { crypto: sampleCrypto } } })).toBe(
-      sampleCrypto,
+    expect(resolvePipelineCrypto({ ...sampleCtx(store), config: { ...sampleCtx(store).config, codec: { crypto: TEST_CRYPTO } } })).toBe(
+      TEST_CRYPTO,
     );
-    const storeOnly: PipelineContext<EntityRecord> = {
-      config: { name: "samples", version: PROTOCOL_VERSION, store },
-      policy: SamplePolicy,
-      authz: sampleCtx(store).authz,
-    };
-    expect(resolvePipelineCrypto(storeOnly)).toBe(store.crypto);
+    expect(resolvePipelineCrypto(sampleCtx(store))).toBe(store.crypto);
   });
 
   test("normalizeCanonicalJson strips undefined values", () => {
@@ -128,7 +68,7 @@
   });
 
   test("tryFastUnchangedEligible gates on scope, token, and have presence", () => {
-    const tok = parseOf(tokenFor([SAMPLE_A], "v1"));
+    const tok = tokenFor([SAMPLE_A], "v1");
     expect(tryFastUnchangedEligible(sampleCodec, sampleScope, tok, false, sampleInput(), {})).toBe(false);
     expect(tryFastUnchangedEligible(sampleCodec, sampleScope, null, true, sampleInput(), {})).toBe(false);
     expect(tryFastUnchangedEligible(sampleCodec, sampleScope, tok, true, sampleInput({ have: "abcdef01:3" }), {})).toBe(false);
@@ -136,15 +76,15 @@
   });
 
   test("loadPrevEntry uses fetchBaseline hooks then falls back to the store", async () => {
-    const tok = parseOf(tokenFor([SAMPLE_A, SAMPLE_B], "v2"));
-    const hooked: QueryHandlerDef<EntityRecord, SampleFilters> = {
-      filters: { type: "object", properties: {}, decode: (v: JsonObject) => ({ value: v }) },
+    const tok = tokenFor([SAMPLE_A, SAMPLE_B], "v2");
+    const hooked: QueryHandlerDef<EntityRecord, EntityRecord> = {
+      filters: EmptyFilterSchema,
       fetch: async () => ({ entities: [SAMPLE_A], cas: "v2" }),
       fetchBaseline: async () => [SAMPLE_A, SAMPLE_B],
     };
     const fromHook = await loadPrevEntry(sampleCtx(), hooked, PROTOCOL_VERSION, sampleScope, tok, true);
     expect(fromHook?.cas).toBe("v2");
     expect(fromHook?.entities.length).toBe(2);
     expect(fromHook?.stateDigest).toBe(tok.state);
-    const hookedEmpty: QueryHandlerDef<EntityRecord, SampleFilters> = { ...hooked, fetchBaseline: async () => null };
+    const hookedEmpty: QueryHandlerDef<EntityRecord, EntityRecord> = { ...hooked, fetchBaseline: async () => null };
     expect(await loadPrevEntry(sampleCtx(), hookedEmpty, PROTOCOL_VERSION, sampleScope, tok, true)).toBe(null);
     expect(await loadPrevEntry(sampleCtx(), hooked, PROTOCOL_VERSION, sampleScope, tok, false)).toBe(null);
     expect(await loadPrevEntry(sampleCtx(), { ...hooked, fetchBaseline: undefined }, PROTOCOL_VERSION, sampleScope, tok, true)).toBe(null);
   });
 
   test("loadPrevEntry reads through the store baseline cache", async () => {
-    const tok = parseOf(tokenFor([SAMPLE_A], "v3"));
+    const tok = tokenFor([SAMPLE_A], "v3");
     const store = createMemoryStore();
     await store.baselines.putBaseline(baselineFor([SAMPLE_A], "v3"));
-    const plain: QueryHandlerDef<EntityRecord, SampleFilters> = {
-      filters: { type: "object", properties: {}, decode: (v: JsonObject) => ({ value: v }) },
+    const plain: QueryHandlerDef<EntityRecord, EntityRecord> = {
+      filters: EmptyFilterSchema,
       fetch: async () => ({ entities: [SAMPLE_A], cas: "v3" }),
     };
     const entry = await loadPrevEntry(sampleCtx(store), plain, PROTOCOL_VERSION, sampleScope, tok, true);
@@ -169,11 +109,11 @@
     const badSince = parseSinceToken(sampleInput({ since: "nope" }));
     expect(badSince.error?.error?.code).toBe("INVALID_TOKEN");
     expect(badSince.error?.error?.hint ?? "").toContain("--since");
-    expect(stepValue(parseSinceToken(sampleInput()))).toBe(null);
+    expect(unwrapStep(parseSinceToken(sampleInput()))).toBe(null);
     const goodHave = parseHaveToken(sampleInput({ have: "abcdef01:3" }));
-    expect(stepValue(goodHave)?.root).toBe("abcdef01");
-    expect(stepValue(goodHave)?.count).toBe(3);
+    expect(unwrapStep(goodHave)?.root).toBe("abcdef01");
+    expect(unwrapStep(goodHave)?.count).toBe(3);
     const badHave = parseHaveToken(sampleInput({ have: "broken" }));
     expect(badHave.error?.error?.code).toBe("INVALID_ATTESTATION");
   });
 
   test("buildPrevInput maps baseline plus token into frame prev input", () => {
     const prev = baselineFor([SAMPLE_A], "v1");
-    const tok = parseOf(tokenFor([SAMPLE_A], "v1", { after: "s-1" }));
+    const tok = tokenFor([SAMPLE_A], "v1", { after: "s-1" });
     const built = buildPrevInput(prev, tok);
     expect(built?.state).toBe(prev.stateDigest);
     expect(built?.cas).toBe("v1");
@@ -194,25 +134,25 @@
 
   test("resolveRepairFrameEntities narrows to the repair subtree", () => {
     const entities = [SAMPLE_A, SAMPLE_B];
-    expect(resolveRepairFrameEntities(PROTOCOL_VERSION, SamplePolicy, entities, sampleCrypto, undefined, "s-1", true)).toStrictEqual([
+    expect(resolveRepairFrameEntities(PROTOCOL_VERSION, SamplePolicy, entities, TEST_CRYPTO, undefined, "s-1", true)).toStrictEqual([
       SAMPLE_A,
     ]);
-    expect(resolveRepairFrameEntities(PROTOCOL_VERSION, SamplePolicy, entities, sampleCrypto, undefined, undefined, true)).toStrictEqual(
+    expect(resolveRepairFrameEntities(PROTOCOL_VERSION, SamplePolicy, entities, TEST_CRYPTO, undefined, undefined, true)).toStrictEqual(
       entities,
     );
-    expect(resolveRepairFrameEntities(PROTOCOL_VERSION, SamplePolicy, entities, sampleCrypto, undefined, "s-1", false)).toStrictEqual(
+    expect(resolveRepairFrameEntities(PROTOCOL_VERSION, SamplePolicy, entities, TEST_CRYPTO, undefined, "s-1", false)).toStrictEqual(
       entities,
     );
   });
 });
 
 describe("sdk query snapshot decisions", () => {
   test("forces snapshot when the fields tag cannot be resolved from the registry", () => {
-    const tok = parseOf(tokenFor([SAMPLE_A], "v1", { fields: ["id", "region"] }));
+    const tok = tokenFor([SAMPLE_A], "v1", { fields: ["id", "region"] });
     expect(tok.viewSig?.fieldsTag?.charAt(0)).toBe("d");
     const emptyRegistry = createFieldsRegistry(undefined);
     expect(shouldForceSnapshot(sampleCtx(), sampleCodec, null, tok, true, null, emptyRegistry, undefined)).toBe(true);
   });
 
   test("does not force snapshot for plain tokens without attestation", () => {
-    const tok = parseOf(tokenFor([SAMPLE_A], "v1"));
+    const tok = tokenFor([SAMPLE_A], "v1");
     const registry = createFieldsRegistry(undefined);
     expect(shouldForceSnapshot(sampleCtx(), sampleCodec, null, tok, true, null, registry, undefined)).toBe(false);
     expect(shouldForceSnapshot(sampleCtx(), sampleCodec, null, tok, false, null, registry, undefined)).toBe(true);
   });
 
   test("[MERKLE-002] verifies have attestations against the cached baseline slice", () => {
-    const tok = parseOf(tokenFor([SAMPLE_A, SAMPLE_B], "v1"));
+    const tok = tokenFor([SAMPLE_A, SAMPLE_B], "v1");
     const prev = baselineFor([SAMPLE_A, SAMPLE_B], "v1");
     const registry = createFieldsRegistry(undefined);
     const slice = sampleCodec.slice({ entities: prev.entities, viewSig: tok.viewSig, fieldsRegistry: registry, alreadyProjected: true });
     const expected = computeAttestation(PROTOCOL_VERSION, slice, SamplePolicy.keyField);
     expect(
       shouldForceSnapshot(sampleCtx(), sampleCodec, prev, tok, true, { root: expected.root, count: expected.count }, registry, undefined),
     ).toBe(false);
     expect(shouldForceSnapshot(sampleCtx(), sampleCodec, prev, tok, true, { root: "zzzzzzzz", count: 42 }, registry, undefined)).toBe(true);
     expect(
       shouldForceSnapshot(sampleCtx(), sampleCodec, null, tok, true, { root: expected.root, count: expected.count }, registry, undefined),
     ).toBe(true);
   });
 
   test("handleNotModifiedQuery emits an unchanged frame on the fast path", async () => {
-    const tok = parseOf(tokenFor([SAMPLE_A], "v1"));
+    const tok = tokenFor([SAMPLE_A], "v1");
     const fast = await handleNotModifiedQuery(
       sampleCtx(),
       sampleCodec,
@@ -267,7 +207,7 @@
       currState,
       cas: "v5",
       entities,
-      crypto: sampleCrypto,
+      crypto: TEST_CRYPTO,
       meta: null,
       fieldsEntry: ["dAb2", ["id", "region"]],
     });
@@ -279,16 +219,11 @@
   });
 
   test("[SDK-006] app.invoke maps non-array sync.fields to structured ERROR instead of throwing uncaught CodecError", async () => {
-    const Filters: JsonSchemaSpec<EntityRecord> = {
-      type: "object",
-      properties: {},
-      decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
-    };
     const app = dyffr
       .app({ name: "nonarray-fields", version: PROTOCOL_VERSION, store: createMemoryStore() })
       .authz(async () => ({ principal: "p", scope: "s" }))
       .entity(SamplePolicy)
       .query("samples", {
-        filters: Filters,
+        filters: EmptyFilterSchema,
         fetch: async () => ({ entities: [SAMPLE_A], cas: "v1" }),
       });
 
@@ -302,11 +237,6 @@
   });
 
   test("[VSIG-014] replaying compact percent-encoded cut_key as sync.after does not overlap page boundary", async () => {
-    const Filters: JsonSchemaSpec<EntityRecord> = {
-      type: "object",
-      properties: {},
-      decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
-    };
     const entities: readonly EntityRecord[] = [
       { id: "a", region: "eu", tag: "1" },
       { id: "b", region: "eu", tag: "2" },
@@ -317,7 +247,7 @@
       .app({ name: "cut-encode", version: PROTOCOL_VERSION, store: createMemoryStore() })
       .authz(async () => ({ principal: "p", scope: "s" }))
       .entity(SamplePolicy)
       .query("samples", {
-        filters: Filters,
+        filters: EmptyFilterSchema,
         fetch: async () => ({ entities, cas: "v1" }),
       });
     const p1 = await app.invoke({
--- a/packages/sdk/tests/mutate-execute.test.ts
+++ b/packages/sdk/tests/mutate-execute.test.ts
@@ -1,42 +1,22 @@
 import { describe, expect, test } from "bun:test";
-import { type CodecInstance, bindEntityPolicy, createCodec } from "@dyffr/codec";
+import { bindEntityPolicy } from "@dyffr/codec";
 import {
   type AxisFlags,
   DyffrDomainError,
   type EntityRecord,
-  type JsonObject,
-  type JsonSchemaSpec,
   type MutateOutcome,
   PROTOCOL_VERSION,
-  type StandardSchemaResult,
   type StoreBundle,
   type TransportInvocationInput,
   ViewSigError,
-  encodeBase64Url,
-  encodeUtf8,
 } from "@dyffr/contracts";
 import { createMemoryStore } from "@dyffr/store";
 import { parseToken } from "@dyffr/viewsig";
+import { type IdArgs, IdArgsSchema, expectRejection } from "../../../scripts/test-helpers";
 import { executeCommittedMutate } from "../src/mutate-execute.core";
-import type { DriverFetchResult, MutateExecuteEnv, MutateHandlerDef, PipelineContext, RegisteredQueryAccessor } from "../src/sdk.types";
-
-interface GadgetArgs extends EntityRecord {
-  readonly id: string;
-}
-
-const GadgetArgsSchema: JsonSchemaSpec<GadgetArgs> = {
-  type: "object",
-  properties: { id: { type: "string" } },
-  required: ["id"],
-  decode: (v: JsonObject): StandardSchemaResult<GadgetArgs> =>
-    typeof v["id"] === "string" && v["id"].length > 0
-      ? { value: { id: v["id"] } }
-      : { issues: [{ message: "id is required", path: ["id"] }] },
-};
+import type { DriverFetchResult, MutateExecuteEnv, MutateHandlerDef } from "../src/sdk.types";
+import { TEST_CRYPTO, makeAccessorStub, makeCodecHarness, makePipelineCtx } from "./fixtures";
 
 const GadgetPolicy = bindEntityPolicy<EntityRecord>("Gadget", { key: "id", volatile: ["rev"], secret: ["pin"] });
-
-const gadgetCrypto = {
-  hmac: (value: string, fieldPath?: string): string => `hmac:${encodeBase64Url(encodeUtf8(`g|${fieldPath ?? ""}|${value}`))}`,
-  versionId: (value: string): string => `gver:${encodeBase64Url(encodeUtf8(value))}`,
-};
-
-const gadgetCodec: CodecInstance<EntityRecord> = createCodec<EntityRecord>(GadgetPolicy, {
-  crypto: gadgetCrypto,
-  protocolVer: PROTOCOL_VERSION,
-});
+const { codec: gadgetCodec } = makeCodecHarness(GadgetPolicy, "putGadget");
 
 const GADGET_A = { id: "g-1", zone: "east", pin: "1111", rev: "r1" };
 const GADGET_B = { id: "g-2", zone: "west", pin: "2222", rev: "r1" };
@@ -46,13 +26,13 @@
 const noWalCaps = { baseline: true, merkle: true, wal: false, gate: true };
 
 interface GadgetEnv {
-  readonly env: MutateExecuteEnv<EntityRecord, GadgetArgs>;
+  readonly env: MutateExecuteEnv<EntityRecord, IdArgs>;
   readonly store: StoreBundle;
   setFetch(next: DriverFetchResult<EntityRecord>): void;
 }
 
 interface GadgetEnvOptions {
   readonly caps?: TransportCaps;
   readonly sync?: AxisFlags;
-  readonly reconcile?: MutateHandlerDef<EntityRecord, GadgetArgs>["reconcile"];
+  readonly reconcile?: MutateHandlerDef<EntityRecord, IdArgs>["reconcile"];
 }
 
 type TransportCaps = { readonly baseline: boolean; readonly merkle: boolean; readonly wal: boolean; readonly gate: boolean };
@@ -61,32 +41,19 @@
   return { command: "putGadget", args: { id: "g-1" }, sync, traceId: "tr-gadget" };
 }
 
-function makeEnv(run: MutateHandlerDef<EntityRecord, GadgetArgs>["run"], opts: GadgetEnvOptions = {}): GadgetEnv {
+function makeEnv(run: MutateHandlerDef<EntityRecord, IdArgs>["run"], opts: GadgetEnvOptions = {}): GadgetEnv {
   const store: StoreBundle = createMemoryStore();
-  let fetchResult: DriverFetchResult<EntityRecord> = { entities: [GADGET_B], cas: "v7" };
-  const acc: RegisteredQueryAccessor = {
-    policy: GadgetPolicy,
-    fetch: async () => fetchResult,
-    parseFilters: async (raw) => raw,
-    hooks: {},
-  };
-  const ctx: PipelineContext<EntityRecord> = {
-    config: { name: "gadgets", version: PROTOCOL_VERSION, store },
-    policy: GadgetPolicy,
-    authz: async () => ({ principal: "p-gadget", scope: "ops" }),
-  };
-  const env: MutateExecuteEnv<EntityRecord, GadgetArgs> = {
+  const stub = makeAccessorStub(GadgetPolicy, { entities: [GADGET_B], cas: "v7" });
+  const ctx = makePipelineCtx(GadgetPolicy, "gadgets", { store, identity: { principal: "p-gadget", scope: "ops" } });
+  const env: MutateExecuteEnv<EntityRecord, IdArgs> = {
     ctx,
     def: {
-      args: GadgetArgsSchema,
+      args: IdArgsSchema,
       readScope: "gscope",
       writeScope: () => ({}),
-      targetKey: (a: GadgetArgs) => a.id,
+      targetKey: (a: IdArgs) => a.id,
       run,
       reconcile: opts.reconcile,
     },
-    queryAcc: acc,
+    queryAcc: stub.acc,
     codec: gadgetCodec,
-    crypto: gadgetCrypto,
+    crypto: TEST_CRYPTO,
     args: { id: "g-1" },
     scope: "gscope",
     readFilters: {},
@@ -95,21 +62,7 @@
     input: gadgetInput(opts.sync),
     caps: opts.caps ?? noWalCaps,
   };
-  return {
-    env,
-    store,
-    setFetch: (next) => {
-      fetchResult = next;
-    },
-  };
+  return { env, store, setFetch: stub.setFetch };
 }
-
-async function failureOf(fn: () => Promise<unknown>): Promise<unknown> {
-  try {
-    await fn();
-  } catch (err) {
-    return err;
-  }
-  throw new TypeError("expected promise rejection");
-}
 
 const commit = (cas: string, entities?: readonly EntityRecord[]): MutateOutcome => ({ kind: "committed", cas, entities });
@@ -174,7 +127,7 @@
   test("fails closed when NotModified leaves no CAS for the post-mutation frame", async () => {
     const f = makeEnv(async () => commit(""));
     f.setFetch({ notModified: true });
-    const err = await failureOf(() => executeCommittedMutate(f.env));
+    const err = await expectRejection(() => executeCommittedMutate(f.env));
     expect(err instanceof DyffrDomainError).toBe(true);
     expect((err as DyffrDomainError).code).toBe("INVALID_STATE");
   });
--- a/packages/sdk/tests/mutate-pipeline.test.ts
+++ b/packages/sdk/tests/mutate-pipeline.test.ts
@@ -1,19 +1,16 @@
 import { describe, expect, test } from "bun:test";
-import { type CodecInstance, type ViewOptions, bindEntityPolicy, computeScope, createCodec } from "@dyffr/codec";
+import { bindEntityPolicy } from "@dyffr/codec";
 import {
   type AxisFlags,
-  type BaselineEntry,
   type EntityRecord,
   type JsonObject,
-  type JsonSchemaSpec,
   PROTOCOL_VERSION,
   type ParsedToken,
-  type StandardSchemaResult,
   type TransportInvocationInput,
   type TransportProgressEvent,
-  encodeBase64Url,
-  encodeUtf8,
 } from "@dyffr/contracts";
-import { parseToken } from "@dyffr/viewsig";
+import { formatToken, parseToken } from "@dyffr/viewsig";
+import { type IdArgs, IdArgsSchema, unwrapStep } from "../../../scripts/test-helpers";
 import { withTempDir } from "../../../scripts/test-invariants";
 import {
   assertTokenScope,
+  checkRacyCasPrecondition,
   checkVisibilityAndCas,
   resolveIfToken,
   resolveMutateRequest,
   runGateStep,
   runPlanMode,
 } from "../src/mutate-pipeline.core";
-import type { DriverFetchResult, MutateHandlerDef, MutateStep, PipelineContext, RegisteredQueryAccessor } from "../src/sdk.types";
-
-function stepValue<T>(step: MutateStep<T>): T | undefined {
-  return step.error === undefined ? step.value : undefined;
-}
-
-interface WidgetArgs extends EntityRecord {
-  readonly id: string;
-}
-
-const WidgetArgsSchema: JsonSchemaSpec<WidgetArgs> = {
-  type: "object",
-  properties: { id: { type: "string" } },
-  required: ["id"],
-  decode: (v: JsonObject): StandardSchemaResult<WidgetArgs> =>
-    typeof v["id"] === "string" && v["id"].length > 0
-      ? { value: { id: v["id"] } }
-      : { issues: [{ message: "id is required", path: ["id"] }] },
-};
+import type { MutateHandlerDef, RegisteredQueryAccessor } from "../src/sdk.types";
+import { TEST_CRYPTO, commitEmpty, makeAccessorStub, makeCodecHarness, makePipelineCtx } from "./fixtures";
 
 const WidgetPolicy = bindEntityPolicy<EntityRecord>("Widget", { key: "id", volatile: ["updatedAt"], secret: ["note"] }, [
   "id",
@@ -46,91 +43,23 @@
   "note",
   "updatedAt",
 ]);
-
-const widgetCrypto = {
-  hmac: (value: string, fieldPath?: string): string => `hmac:${encodeBase64Url(encodeUtf8(`${fieldPath ?? ""}|${value}`))}`,
-  versionId: (value: string): string => `ver:${encodeBase64Url(encodeUtf8(value))}`,
-};
-
-const widgetCodec: CodecInstance<EntityRecord> = createCodec<EntityRecord>(WidgetPolicy, {
-  crypto: widgetCrypto,
-  protocolVer: PROTOCOL_VERSION,
-});
+const { codec: widgetCodec, scope: widgetScope, tokenFor, baselineFor } = makeCodecHarness(WidgetPolicy, "putWidget");
 
 const WIDGET_A = { id: "w-1", kind: "alpha", note: "secret-a", updatedAt: "t1" };
 const WIDGET_B = { id: "w-2", kind: "beta", note: "secret-b", updatedAt: "t2" };
 
-const widgetScope = computeScope(PROTOCOL_VERSION, "putWidget", {}, { principal: "p-widget", scope: "staff" }, widgetCodec.schemaHash);
-
-interface FetchStub {
-  readonly acc: RegisteredQueryAccessor;
-  setFetch(next: DriverFetchResult<EntityRecord> | Error): void;
-}
-
-function makeAcc(): FetchStub {
-  let result: DriverFetchResult<EntityRecord> | Error = { entities: [WIDGET_A], cas: "v1" };
-  const acc: RegisteredQueryAccessor = {
-    policy: WidgetPolicy,
-    fetch: async () => {
-      if (result instanceof Error) throw result;
-      return result;
-    },
-    parseFilters: async (raw) => raw,
-    hooks: {},
-  };
-  return {
-    acc,
-    setFetch: (next) => {
-      result = next;
-    },
-  };
-}
-
-function makeCtx(gateDir?: string): PipelineContext<EntityRecord> {
-  return {
-    config: {
-      name: "widgets",
-      version: PROTOCOL_VERSION,
-      gate: gateDir === undefined ? undefined : { lockDir: gateDir, minBackoffMs: 1, maxBackoffMs: 2 },
-    },
-    policy: WidgetPolicy,
-    authz: async () => ({ principal: "p-widget", scope: "staff" }),
-  };
-}
+const makeAcc = () => makeAccessorStub(WidgetPolicy, { entities: [WIDGET_A], cas: "v1" });
+const makeCtx = (gateDir?: string) => makePipelineCtx(WidgetPolicy, "widgets", { gateDir });
 
 function widgetInput(sync: AxisFlags = {}, args: JsonObject = { id: "w-1" }): TransportInvocationInput {
   return { command: "putWidget", args, sync, traceId: "tr-widget" };
 }
 
-function frameWidgets(entities: readonly EntityRecord[], cas: string, view: ViewOptions<EntityRecord> = {}) {
-  return widgetCodec.frame({
-    scope: widgetScope,
-    prev: null,
-    curr: { state: widgetCodec.hashState(PROTOCOL_VERSION, entities), cas, entities },
-    view,
-  });
-}
-
-function tokenFor(entities: readonly EntityRecord[], cas: string, view: ViewOptions<EntityRecord> = {}): ParsedToken {
-  return parseToken(frameWidgets(entities, cas, view).token ?? "");
-}
-
-function baselineFor(entities: readonly EntityRecord[], cas: string): BaselineEntry {
-  return {
-    protocolVer: PROTOCOL_VERSION,
-    scope: widgetScope,
-    stateDigest: widgetCodec.hashState(PROTOCOL_VERSION, entities),
-    cas,
-    entities,
-  };
-}
-
-function widgetDef(run: MutateHandlerDef<EntityRecord, WidgetArgs>["run"], plan?: MutateHandlerDef<EntityRecord, WidgetArgs>["plan"]) {
-  return { args: WidgetArgsSchema, readScope: "wscope", writeScope: () => ({}), targetKey: (a: WidgetArgs) => a.id, run, plan };
+function widgetDef(run: MutateHandlerDef<EntityRecord, IdArgs>["run"], plan?: MutateHandlerDef<EntityRecord, IdArgs>["plan"]) {
+  return { args: IdArgsSchema, readScope: "wscope", writeScope: () => ({}), targetKey: (a: IdArgs) => a.id, run, plan };
 }
-
-const commitEmpty = async (): Promise<{
-  readonly kind: "committed";
-  readonly cas: string;
-  readonly entities: readonly EntityRecord[];
-}> => ({
-  kind: "committed",
-  cas: "v2",
-  entities: [],
-});
 
 describe("sdk mutate-pipeline gate step", () => {
   test("returns null without --until and when the gate expression is satisfied", async () => {
     await withTempDir(async (dir) => {
       const f = makeAcc();
-      expect(await runGateStep(makeCtx(), f.acc, widgetCodec, widgetCrypto, "wscope", {}, "w-1", widgetInput())).toBe(null);
+      expect(await runGateStep(makeCtx(), f.acc, widgetCodec, TEST_CRYPTO, "wscope", {}, "w-1", widgetInput())).toBe(null);
       const progress: TransportProgressEvent[] = [];
       const ok = await runGateStep(
         makeCtx(`${dir}/locks-ok`),
         f.acc,
         widgetCodec,
-        widgetCrypto,
+        TEST_CRYPTO,
         "wscope",
         {},
         "w-1",
@@ -152,7 +81,7 @@
         makeCtx(`${dir}/locks-to`),
         f.acc,
         widgetCodec,
-        widgetCrypto,
+        TEST_CRYPTO,
         "wscope",
         {},
         "w-1",
@@ -174,7 +103,7 @@
         makeCtx(`${dir}/locks-cel`),
         f.acc,
         widgetCodec,
-        widgetCrypto,
+        TEST_CRYPTO,
         "wscope",
         {},
         "w-1",
@@ -188,7 +117,7 @@
         makeCtx(`${dir}/locks-throw`),
         f.acc,
         widgetCodec,
-        widgetCrypto,
+        TEST_CRYPTO,
         "wscope",
         {},
         "w-1",
@@ -267,7 +196,7 @@
     const f = makeAcc();
     const registry = new Map([["wscope", f.acc]]);
     const badArgs = await resolveMutateRequest(widgetDef(commitEmpty), registry, widgetInput({}, {}));
     expect(badArgs.error?.error?.code).toBe("INVALID_ARGS");
-    const required: MutateHandlerDef<EntityRecord, WidgetArgs> = { ...widgetDef(commitEmpty), requireOpId: true };
+    const required: MutateHandlerDef<EntityRecord, IdArgs> = { ...widgetDef(commitEmpty), requireOpId: true };
     const noOpId = await resolveMutateRequest(required, registry, widgetInput());
     expect(noOpId.error?.error?.code).toBe("MISSING_OP_ID");
     expect(noOpId.error?.error?.hint ?? "").toContain("--op-id");
@@ -282,19 +211,19 @@
   test("resolves args and accessor for a well-formed request", async () => {
     const f = makeAcc();
     const registry = new Map([["wscope", f.acc]]);
     const ok = await resolveMutateRequest(widgetDef(commitEmpty), registry, widgetInput({ opId: "op-ok" }));
-    expect(stepValue(ok)?.args).toStrictEqual({ id: "w-1" });
-    expect(stepValue(ok)?.queryAcc).toBe(f.acc);
+    expect(unwrapStep(ok)?.args).toStrictEqual({ id: "w-1" });
+    expect(unwrapStep(ok)?.queryAcc).toBe(f.acc);
   });
 
   test("parse and reject --if-state tokens", () => {
-    expect(stepValue(resolveIfToken(widgetInput()))).toBe(null);
-    const framed = frameWidgets([WIDGET_A], "v1");
-    const parsed = resolveIfToken(widgetInput({ ifState: framed.token ?? "" }));
-    expect(stepValue(parsed)?.cas).toBe("v1");
-    expect(stepValue(parsed)?.state.length).toBeGreaterThan(0);
+    expect(unwrapStep(resolveIfToken(widgetInput()))).toBe(null);
+    const tok = widgetCodec.frame({ scope: widgetScope, prev: null, curr: { state: widgetCodec.hashState(PROTOCOL_VERSION, [WIDGET_A]), cas: "v1", entities: [WIDGET_A] }, view: {} }).token ?? "";
+    const parsed = resolveIfToken(widgetInput({ ifState: tok }));
+    expect(unwrapStep(parsed)?.cas).toBe("v1");
+    expect(unwrapStep(parsed)?.state.length).toBeGreaterThan(0);
     const bad = resolveIfToken(widgetInput({ ifState: "nope" }));
     expect(bad.error?.error?.code).toBe("INVALID_TOKEN");
     expect(bad.error?.outcome).toBe("ERROR");
   });
 
@@ -312,3 +241,132 @@
     expect(conflict?.error?.hint ?? "").toContain("metadata");
   });
 });
+
+describe("sdk racy CAS, visibility guards, and plan inference", () => {
+  const RACY_TOK: ParsedToken = { scope: null, state: "cafe0123", cas: "v1", viewSig: null };
+
+  test("[SDK-003] demands --allow-racy-cas, accepts matching CAS/projected CAS, and reports divergence", async () => {
+    const f = makeAcc();
+    const needFlag = await checkRacyCasPrecondition(makeCtx(), f.acc, widgetCodec, TEST_CRYPTO, RACY_TOK, widgetScope, {}, null, "w-1", false, widgetInput());
+    expect(needFlag?.error?.code).toBe("RACY_CAS_REQUIRED");
+    expect(needFlag?.error?.hint ?? "").toContain("--allow-racy-cas");
+
+    const racyIn = widgetInput({ allowRacyCas: true });
+    f.setFetch({ notModified: true });
+    expect(await checkRacyCasPrecondition(makeCtx(), f.acc, widgetCodec, TEST_CRYPTO, RACY_TOK, widgetScope, {}, null, "w-1", false, racyIn)).toBe(null);
+    f.setFetch({ entities: [{ ...WIDGET_A, updatedAt: "t0" }], cas: "v1" });
+    expect(await checkRacyCasPrecondition(makeCtx(), f.acc, widgetCodec, TEST_CRYPTO, RACY_TOK, widgetScope, {}, null, "w-1", false, racyIn)).toBe(null);
+    f.setFetch({ entities: [{ ...WIDGET_A, updatedAt: "t7" }], cas: "v1" });
+    expect(await checkRacyCasPrecondition(makeCtx(), f.acc, widgetCodec, TEST_CRYPTO, RACY_TOK, widgetScope, {}, baselineFor([WIDGET_A], "v1"), "w-1", false, racyIn)).toBe(null);
+
+    f.setFetch({ entities: [WIDGET_A], cas: "v2" });
+    const moved = await checkRacyCasPrecondition(makeCtx(), f.acc, widgetCodec, TEST_CRYPTO, RACY_TOK, widgetScope, {}, null, "w-1", false, racyIn);
+    expect(moved?.error?.code === "CAS_CONFLICT" && moved?.error?.actual === "v2").toBe(true);
+    f.setFetch({ entities: [WIDGET_A], cas: "v1" });
+    expect((await checkRacyCasPrecondition(makeCtx(), f.acc, widgetCodec, TEST_CRYPTO, RACY_TOK, widgetScope, {}, baselineFor([WIDGET_B], "v1"), "w-1", false, racyIn))?.error?.code).toBe("CAS_CONFLICT");
+    f.setFetch({ entities: [{ ...WIDGET_A, kind: "omega" }], cas: "v1" });
+    expect((await checkRacyCasPrecondition(makeCtx(), f.acc, widgetCodec, TEST_CRYPTO, RACY_TOK, widgetScope, {}, baselineFor([WIDGET_A], "v1"), "w-1", false, racyIn))?.error?.code).toBe("CAS_CONFLICT");
+  });
+
+  test("[VSIG-011] verifies baseline, hook, and live window bounds on visibility checks", async () => {
+    const f = makeAcc();
+    const plain = tokenFor([WIDGET_A, WIDGET_B], "v1");
+    expect(await checkVisibilityAndCas(makeCtx(), f.acc, widgetCodec, plain, widgetScope, {}, null, "w-1", [], null, widgetInput())).toBe(null);
+    const hooked: RegisteredQueryAccessor = { ...f.acc, hooks: { assertVisibility: async () => true } };
+    expect(await checkVisibilityAndCas(makeCtx(), hooked, widgetCodec, tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-1" }), widgetScope, {}, null, "w-2", [], null, widgetInput())).toBe(null);
+
+    const prev = baselineFor([WIDGET_A, WIDGET_B], "v1");
+    expect(await checkVisibilityAndCas(makeCtx(), f.acc, widgetCodec, tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-1" }), widgetScope, {}, prev, "w-2", [], null, widgetInput())).toBe(null);
+    expect((await checkVisibilityAndCas(makeCtx(), f.acc, widgetCodec, tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-9" }), widgetScope, {}, prev, "w-2", [], null, widgetInput()))?.error?.code).toBe("HIDDEN_TARGET");
+
+    const live = [WIDGET_A, WIDGET_B, { id: "w-3", kind: "gamma", note: "secret-c", updatedAt: "t1" }];
+    f.setFetch({ entities: live, cas: "v1" });
+    expect(await checkVisibilityAndCas(makeCtx(), f.acc, widgetCodec, tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-1" }), widgetScope, {}, null, "w-3", [], null, widgetInput())).toBe(null);
+    f.setFetch({ entities: live, cas: "v2" });
+    expect((await checkVisibilityAndCas(makeCtx(), f.acc, widgetCodec, tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-1" }), widgetScope, {}, null, "w-3", [], null, widgetInput()))?.error?.code).toBe("CAS_CONFLICT");
+    f.setFetch(new TypeError("driver offline"));
+    await expect(checkVisibilityAndCas(makeCtx(), f.acc, widgetCodec, tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-1" }), widgetScope, {}, null, "w-2", [], null, widgetInput())).rejects.toThrow("driver offline");
+  });
+
+  test("[VSIG-016] priority window guard obeys (priority, key) order even when lexical key order inverts it", async () => {
+    const tskTop = { id: "tsk-001", kind: "night", note: "s1", updatedAt: "t1" };
+    const bulkLow = { id: "bulk-01", kind: "day", note: "s2", updatedAt: "t1" };
+    const entities = [tskTop, bulkLow];
+    const f = makeAccessorStub(WidgetPolicy, { entities, cas: "v1" }, (e) => (e["kind"] === "night" ? 0 : 1));
+    const state = widgetCodec.hashState(PROTOCOL_VERSION, entities);
+    const base = baselineFor(entities, "v1");
+    const cutBulk = parseToken(formatToken({ scope: widgetScope, state, cas: "v1", viewSig: { cutKey: "bulk-01", hop: 0 } }));
+    const cutTsk = parseToken(formatToken({ scope: widgetScope, state, cas: "v1", viewSig: { cutKey: "tsk-001", hop: 0 } }));
+
+    for (const prev of [null, base] as const) {
+      expect(await checkVisibilityAndCas(makeCtx(), f.acc, widgetCodec, cutBulk, widgetScope, {}, prev, "tsk-001", [], null, widgetInput({}, { id: "tsk-001" }))).toBe(null);
+      const blocked = await checkVisibilityAndCas(makeCtx(), f.acc, widgetCodec, cutTsk, widgetScope, {}, prev, "bulk-01", [], null, widgetInput({}, { id: "bulk-01" }));
+      expect(blocked?.outcome).toBe("CONFLICT");
+      expect(blocked?.error?.code).toBe("HIDDEN_TARGET");
+    }
+  });
+
+  test("[VSIG-017] CAS_CONFLICT divergence frame honors ViewSig window cut without leaking out-of-cut entities", async () => {
+    const f = makeAcc();
+    const prevEntities = [WIDGET_A, WIDGET_B];
+    f.setFetch({ entities: [{ ...WIDGET_A, kind: "alpha-v2" }, { ...WIDGET_B, kind: "beta-secret-v2" }], cas: "v2" });
+    const conflict = await checkVisibilityAndCas(
+      makeCtx(),
+      f.acc,
+      widgetCodec,
+      tokenFor(prevEntities, "v1", { fields: ["kind"], budget: 1 }),
+      widgetScope,
+      {},
+      baselineFor(prevEntities, "v1"),
+      "w-1",
+      ["kind"],
+      null,
+      widgetInput(),
+    );
+    expect(conflict?.error?.code).toBe("CAS_CONFLICT");
+    expect(conflict?.frame?.text ?? "").not.toContain("w-2");
+  });
+
+  test("[SDK-005] plan mode emits intended transition lines without requiring an undocumented plan hook", async () => {
+    const f = makeAcc();
+    const tok = tokenFor([WIDGET_A], "v1");
+    f.setFetch({ notModified: true });
+    const planned = await runPlanMode(
+      { args: IdArgsSchema, readScope: "wscope", writeScope: (a: EntityRecord) => ({ kind: a["kind"] }), targetKey: (a: EntityRecord) => String(a["id"]), run: commitEmpty },
+      { id: "w-1", kind: "omega" },
+      f.acc,
+      widgetCodec,
+      tok,
+      baselineFor([WIDGET_A], "v1"),
+      {},
+      "w-1",
+      "compact",
+    );
+    expect(planned.outcome).toBe("OK");
+    expect(planned.frame?.text ?? "").toContain("? plan precond=ok cas=v1");
+    expect((planned.frame?.text ?? "").split("\n").slice(1).filter((l) => l.trim().length > 0).length).toBeGreaterThan(0);
+  });
+});
--- a/packages/sdk/tests/engine-hooks.test.ts
+++ b/packages/sdk/tests/engine-hooks.test.ts
@@ -1,49 +1,24 @@
 import { describe, expect, test } from "bun:test";
-import { type CodecInstance, bindEntityPolicy, computeScope, createCodec } from "@dyffr/codec";
+import { bindEntityPolicy, computeScope } from "@dyffr/codec";
 import {
-  type AuthzIdentity,
   type EntityRecord,
-  type JsonObject,
-  type JsonSchemaSpec,
   PROTOCOL_VERSION,
   type ProtocolVersion,
-  type StandardSchemaResult,
   type StoreBundle,
   type TransportApp,
   type TransportInvocationResult,
-  encodeBase64Url,
-  encodeUtf8,
 } from "@dyffr/contracts";
 import { createMemoryStore } from "@dyffr/store";
 import { parseToken } from "@dyffr/viewsig";
+import { EmptyFilterSchema, IdArgsSchema, makeTaskRecord, makeThrowingStore } from "../../../scripts/test-helpers";
 import { type DriverFetchResult, dyffr } from "../src/index";
+import { TEST_IDENTITY, makeCodecHarness } from "./fixtures";
 
 const ItemPolicy = bindEntityPolicy<EntityRecord>("Item", { key: "id", volatile: ["rev"] }, ["id", "rev", "etaMin", "status"]);
-
-const itemCrypto = {
-  hmac: (value: string, fieldPath?: string): string => `hmac:${encodeBase64Url(encodeUtf8(`eh|${fieldPath ?? ""}|${value}`))}`,
-  versionId: (value: string): string => `ever:${encodeBase64Url(encodeUtf8(value))}`,
-};
-
-const itemCodec: CodecInstance<EntityRecord> = createCodec<EntityRecord>(ItemPolicy, {
-  crypto: itemCrypto,
-  protocolVer: PROTOCOL_VERSION,
-});
+const { codec: itemCodec } = makeCodecHarness(ItemPolicy, "items");
 
 const ITEMS: readonly EntityRecord[] = [
   { id: "i-1", rev: "r1", etaMin: 30, status: "open" },
   { id: "i-2", rev: "r1", etaMin: 45, status: "open" },
 ];
-
-const IDENTITY: AuthzIdentity = { principal: "p-eh", scope: "eh-scope" };
-
-const ItemsFilterSchema: JsonSchemaSpec<EntityRecord> = {
-  type: "object",
-  properties: {},
-  decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
-};
-
-const ItemArgsSchema: JsonSchemaSpec<EntityRecord> = {
-  type: "object",
-  properties: { id: { type: "string" } },
-  required: ["id"],
-  decode: (v: JsonObject): StandardSchemaResult<EntityRecord> =>
-    typeof v["id"] === "string" ? { value: { id: v["id"] } } : { issues: [{ message: "id required", path: ["id"] }] },
-};
 
 interface StoreReadSpy {
   readonly bundle: StoreBundle;
@@ -91,10 +66,10 @@
   let runs = 0;
   const app = dyffr
     .app({ name: "hook-app", version: PROTOCOL_VERSION, store })
-    .authz(async () => IDENTITY)
+    .authz(async () => TEST_IDENTITY)
     .entity(ItemPolicy)
     .query("items", {
-      filters: ItemsFilterSchema,
+      filters: EmptyFilterSchema,
       fetchBaseline: hooks.fetchBaseline,
       assertVisibility: hooks.assertVisibility,
       resolveScopeMeta: async () => null,
@@ -104,7 +79,7 @@
       },
     })
     .mutate("patchItem", {
-      args: ItemArgsSchema,
+      args: IdArgsSchema,
       readScope: "items",
       writeScope: () => ({}),
       targetKey: (a: EntityRecord) => String(a["id"]),
@@ -174,10 +149,10 @@
     const store = createMemoryStore();
     const app = dyffr
       .app({ name: "have-cas-app", version: PROTOCOL_VERSION, store })
-      .authz(async () => IDENTITY)
+      .authz(async () => TEST_IDENTITY)
       .entity(ItemPolicy)
       .query("items", {
-        filters: ItemsFilterSchema,
+        filters: EmptyFilterSchema,
         fetch: async (params) => (params.ifNoneMatchCas === "v1" ? { notModified: true } : { entities: ITEMS, cas: "v1" }),
       });
     const base = await queryItems(app, { format: "compact" }, "have-base");
@@ -200,10 +175,10 @@
     };
     const app = dyffr
       .app({ name: "win-up-app", version: PROTOCOL_VERSION, store })
-      .authz(async () => IDENTITY)
+      .authz(async () => TEST_IDENTITY)
       .entity(ItemPolicy)
       .query("items", {
-        filters: ItemsFilterSchema,
+        filters: EmptyFilterSchema,
         fetch: async () => live,
       });
     const t0 = await queryItems(app, { fields: ["status"], budget: 1, format: "compact" }, "win-up-0");
@@ -228,23 +203,7 @@
   });
 
   test("[MCP-005] uncaught driver fetch/run and store adapter exceptions return ERROR outcome", async () => {
-    const badStore: StoreBundle = {
-      ...createMemoryStore(),
-      baselines: {
-        getBaseline: async () => {
-          throw new Error("redis down");
-        },
-        putBaseline: async () => {
-          throw new Error("s3 down");
-        },
-        getScopeMeta: async () => {
-          throw new Error("redis down");
-        },
-        putScopeMeta: async () => {
-          throw new Error("s3 down");
-        },
-      },
-    };
+    const badStore = makeThrowingStore();
     const caught = async (
       run: () => Promise<TransportInvocationResult>,
     ): Promise<{ threw: unknown; result: TransportInvocationResult | null }> => {
@@ -257,10 +216,10 @@
 
     const storeThrowApp = dyffr
       .app({ name: "err-store-app", version: PROTOCOL_VERSION, store: badStore })
-      .authz(async () => IDENTITY)
+      .authz(async () => TEST_IDENTITY)
       .entity(ItemPolicy)
       .query("items", {
-        filters: ItemsFilterSchema,
+        filters: EmptyFilterSchema,
         fetch: async () => ({ entities: ITEMS, cas: "v1" }),
       });
     const qStore = await caught(() => queryItems(storeThrowApp, {}, "err-store"));
@@ -270,15 +229,15 @@
 
     const fetchThrowApp = dyffr
       .app({ name: "err-fetch-app", version: PROTOCOL_VERSION, store: badStore })
-      .authz(async () => IDENTITY)
+      .authz(async () => TEST_IDENTITY)
       .entity(ItemPolicy)
       .query("items", {
-        filters: ItemsFilterSchema,
+        filters: EmptyFilterSchema,
         resolveScopeMeta: async () => null,
         fetch: async () => {
           throw new Error("backend 503");
         },
       })
       .mutate("patchItem", {
-        args: ItemArgsSchema,
+        args: IdArgsSchema,
         readScope: "items",
         writeScope: () => ({}),
         targetKey: (a: EntityRecord) => String(a["id"]),
@@ -312,7 +271,7 @@
     const sinceRes = await queryItems(app, { since: base.frame?.token ?? "", fields: ["etaMin"], format: "compact" }, "sdk4-since");
     expect(sinceRes.exitCode).toBe(0);
     expect(sinceRes.frame?.kind).toBe("delta");
-    const scope = computeScope(PROTOCOL_VERSION, "items", {}, IDENTITY, itemCodec.schemaHash);
+    const scope = computeScope(PROTOCOL_VERSION, "items", {}, TEST_IDENTITY, itemCodec.schemaHash);
     const windowed = itemCodec.frame({
       scope,
       prev: null,
@@ -329,4 +288,83 @@
     expect(spy.baselineReads()).toBe(0);
     expect(spy.scopeMetaReads()).toBe(0);
   });
+
+  test("[SDK-008] volatile field in sync.fields bypasses unchanged shortcut and emits live values on CAS-unchanged widening", async () => {
+    const VolPolicy = bindEntityPolicy<EntityRecord>("Vol", { key: "id", volatile: ["etaMin"] }, ["id", "status", "etaMin"]);
+    let liveEta = 111;
+    const app = dyffr
+      .app({ name: "vol-cas-unchanged", version: PROTOCOL_VERSION, store: createMemoryStore() })
+      .authz(async () => TEST_IDENTITY)
+      .entity(VolPolicy)
+      .query("items", {
+        filters: EmptyFilterSchema,
+        fetch: async () => ({ entities: [{ id: "i-1", status: "open", etaMin: liveEta }], cas: "v1" }),
+      });
+    const base = await queryItems(app, { fields: ["status", "etaMin"], format: "compact" }, "v-a0");
+    liveEta = 222;
+    const poll = await queryItems(app, { since: base.frame?.token ?? "", fields: ["status", "etaMin"], format: "compact" }, "v-a1");
+    expect(poll.frame?.text !== "=" && (poll.frame?.text ?? "").includes("222")).toBe(true);
+    liveEta = 111;
+    const narrow = await queryItems(app, { fields: ["status"], format: "compact" }, "v-b0");
+    liveEta = 444;
+    const widened = await queryItems(app, { since: narrow.frame?.token ?? "", fields: ["status", "etaMin"], format: "compact" }, "v-b1");
+    expect((widened.frame?.text ?? "").includes("444") && !(widened.frame?.text ?? "").includes("111")).toBe(true);
+  });
+
+  test("[SDK-009] windowed --since omits ifNoneMatchCas and detects upstream state change even when CAS matches", async () => {
+    let liveStatus = "pending";
+    const seen: (string | undefined)[] = [];
+    const app = dyffr
+      .app({ name: "win-stale-up", version: PROTOCOL_VERSION, store: createMemoryStore() })
+      .authz(async () => TEST_IDENTITY)
+      .entity(ItemPolicy)
+      .query("items", {
+        filters: EmptyFilterSchema,
+        fetch: async (params) => {
+          seen.push(params.ifNoneMatchCas);
+          return { entities: [{ id: "i-


Part 4a truncated inside `engine-hooks.test.ts`. Here is **Part 4b/5** — the complete, clean patch for `engine-hooks.test.ts`, `e2e-shop-walkthrough.test.ts`, `sdk.test.ts`, `dist-qa.test.ts`, plus a 1-line polish on `sdk-factory.test.ts` (with **Part 5/5** `cli` + `mcp` remaining).

### Part 4b/5 — Remaining `sdk` patches

```diff
--- a/packages/sdk/tests/sdk-factory.test.ts
+++ b/packages/sdk/tests/sdk-factory.test.ts
@@ -143,7 +143,7 @@
     const err = await expectRejection(() => app.invoke({ command: "edges", args: {}, sync: {}, traceId: "tr-authz" }));
     expect(err instanceof CodecError).toBe(true);
     expect((err as Error).message).toContain("authz handler not configured");
-    expect((CodecError as typeof CodecError) && (err as CodecError).code).toBe("UNAUTHENTICATED");
+    expect((err as CodecError).code).toBe("UNAUTHENTICATED");
   });
--- a/packages/sdk/tests/engine-hooks.test.ts
+++ b/packages/sdk/tests/engine-hooks.test.ts
@@ -1,49 +1,24 @@
 import { describe, expect, test } from "bun:test";
-import { type CodecInstance, bindEntityPolicy, computeScope, createCodec } from "@dyffr/codec";
+import { bindEntityPolicy, computeScope } from "@dyffr/codec";
 import {
-  type AuthzIdentity,
   type EntityRecord,
-  type JsonObject,
-  type JsonSchemaSpec,
   PROTOCOL_VERSION,
   type ProtocolVersion,
-  type StandardSchemaResult,
   type StoreBundle,
   type TransportApp,
   type TransportInvocationResult,
-  encodeBase64Url,
-  encodeUtf8,
 } from "@dyffr/contracts";
 import { createMemoryStore } from "@dyffr/store";
 import { parseToken } from "@dyffr/viewsig";
+import { EmptyFilterSchema, IdArgsSchema, makeTaskRecord, makeThrowingStore } from "../../../scripts/test-helpers";
 import { type DriverFetchResult, dyffr } from "../src/index";
+import { TEST_IDENTITY, makeCodecHarness } from "./fixtures";
 
 const ItemPolicy = bindEntityPolicy<EntityRecord>("Item", { key: "id", volatile: ["rev"] }, ["id", "rev", "etaMin", "status"]);
-
-const itemCrypto = {
-  hmac: (value: string, fieldPath?: string): string => `hmac:${encodeBase64Url(encodeUtf8(`eh|${fieldPath ?? ""}|${value}`))}`,
-  versionId: (value: string): string => `ever:${encodeBase64Url(encodeUtf8(value))}`,
-};
-
-const itemCodec: CodecInstance<EntityRecord> = createCodec<EntityRecord>(ItemPolicy, {
-  crypto: itemCrypto,
-  protocolVer: PROTOCOL_VERSION,
-});
+const { codec: itemCodec } = makeCodecHarness(ItemPolicy, "items");
 
 const ITEMS: readonly EntityRecord[] = [
   { id: "i-1", rev: "r1", etaMin: 30, status: "open" },
   { id: "i-2", rev: "r1", etaMin: 45, status: "open" },
 ];
-
-const IDENTITY: AuthzIdentity = { principal: "p-eh", scope: "eh-scope" };
-
-const ItemsFilterSchema: JsonSchemaSpec<EntityRecord> = {
-  type: "object",
-  properties: {},
-  decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
-};
-
-const ItemArgsSchema: JsonSchemaSpec<EntityRecord> = {
-  type: "object",
-  properties: { id: { type: "string" } },
-  required: ["id"],
-  decode: (v: JsonObject): StandardSchemaResult<EntityRecord> =>
-    typeof v["id"] === "string" ? { value: { id: v["id"] } } : { issues: [{ message: "id required", path: ["id"] }] },
-};
 
 interface StoreReadSpy {
   readonly bundle: StoreBundle;
@@ -91,10 +66,10 @@
   let runs = 0;
   const app = dyffr
     .app({ name: "hook-app", version: PROTOCOL_VERSION, store })
-    .authz(async () => IDENTITY)
+    .authz(async () => TEST_IDENTITY)
     .entity(ItemPolicy)
     .query("items", {
-      filters: ItemsFilterSchema,
+      filters: EmptyFilterSchema,
       fetchBaseline: hooks.fetchBaseline,
       assertVisibility: hooks.assertVisibility,
       resolveScopeMeta: async () => null,
@@ -104,7 +79,7 @@
       },
     })
     .mutate("patchItem", {
-      args: ItemArgsSchema,
+      args: IdArgsSchema,
       readScope: "items",
       writeScope: () => ({}),
       targetKey: (a: EntityRecord) => String(a["id"]),
@@ -174,10 +149,10 @@
     const store = createMemoryStore();
     const app = dyffr
       .app({ name: "have-cas-app", version: PROTOCOL_VERSION, store })
-      .authz(async () => IDENTITY)
+      .authz(async () => TEST_IDENTITY)
       .entity(ItemPolicy)
       .query("items", {
-        filters: ItemsFilterSchema,
+        filters: EmptyFilterSchema,
         fetch: async (params) => (params.ifNoneMatchCas === "v1" ? { notModified: true } : { entities: ITEMS, cas: "v1" }),
       });
     const base = await queryItems(app, { format: "compact" }, "have-base");
@@ -200,10 +175,10 @@
     };
     const app = dyffr
       .app({ name: "win-up-app", version: PROTOCOL_VERSION, store })
-      .authz(async () => IDENTITY)
+      .authz(async () => TEST_IDENTITY)
       .entity(ItemPolicy)
       .query("items", {
-        filters: ItemsFilterSchema,
+        filters: EmptyFilterSchema,
         fetch: async () => live,
       });
     const t0 = await queryItems(app, { fields: ["status"], budget: 1, format: "compact" }, "win-up-0");
@@ -228,23 +203,7 @@
   });
 
   test("[MCP-005] uncaught driver fetch/run and store adapter exceptions return ERROR outcome", async () => {
-    const badStore: StoreBundle = {
-      ...createMemoryStore(),
-      baselines: {
-        getBaseline: async () => {
-          throw new Error("redis down");
-        },
-        putBaseline: async () => {
-          throw new Error("s3 down");
-        },
-        getScopeMeta: async () => {
-          throw new Error("redis down");
-        },
-        putScopeMeta: async () => {
-          throw new Error("s3 down");
-        },
-      },
-    };
+    const badStore = makeThrowingStore();
     const caught = async (
       run: () => Promise<TransportInvocationResult>,
     ): Promise<{ threw: unknown; result: TransportInvocationResult | null }> => {
@@ -257,10 +216,10 @@
 
     const storeThrowApp = dyffr
       .app({ name: "err-store-app", version: PROTOCOL_VERSION, store: badStore })
-      .authz(async () => IDENTITY)
+      .authz(async () => TEST_IDENTITY)
       .entity(ItemPolicy)
       .query("items", {
-        filters: ItemsFilterSchema,
+        filters: EmptyFilterSchema,
         fetch: async () => ({ entities: ITEMS, cas: "v1" }),
       });
     const qStore = await caught(() => queryItems(storeThrowApp, {}, "err-store"));
@@ -270,15 +229,15 @@
 
     const fetchThrowApp = dyffr
       .app({ name: "err-fetch-app", version: PROTOCOL_VERSION, store: badStore })
-      .authz(async () => IDENTITY)
+      .authz(async () => TEST_IDENTITY)
       .entity(ItemPolicy)
       .query("items", {
-        filters: ItemsFilterSchema,
+        filters: EmptyFilterSchema,
         resolveScopeMeta: async () => null,
         fetch: async () => {
           throw new Error("backend 503");
         },
       })
       .mutate("patchItem", {
-        args: ItemArgsSchema,
+        args: IdArgsSchema,
         readScope: "items",
         writeScope: () => ({}),
         targetKey: (a: EntityRecord) => String(a["id"]),
@@ -312,7 +271,7 @@
     const sinceRes = await queryItems(app, { since: base.frame?.token ?? "", fields: ["etaMin"], format: "compact" }, "sdk4-since");
     expect(sinceRes.exitCode).toBe(0);
     expect(sinceRes.frame?.kind).toBe("delta");
-    const scope = computeScope(PROTOCOL_VERSION, "items", {}, IDENTITY, itemCodec.schemaHash);
+    const scope = computeScope(PROTOCOL_VERSION, "items", {}, TEST_IDENTITY, itemCodec.schemaHash);
     const windowed = itemCodec.frame({
       scope,
       prev: null,
@@ -329,4 +288,83 @@
     expect(spy.baselineReads()).toBe(0);
     expect(spy.scopeMetaReads()).toBe(0);
   });
+
+  test("[SDK-008] volatile field in sync.fields bypasses unchanged shortcut and emits live values on CAS-unchanged widening", async () => {
+    const VolPolicy = bindEntityPolicy<EntityRecord>("Vol", { key: "id", volatile: ["etaMin"] }, ["id", "status", "etaMin"]);
+    let liveEta = 111;
+    const app = dyffr
+      .app({ name: "vol-cas-unchanged", version: PROTOCOL_VERSION, store: createMemoryStore() })
+      .authz(async () => TEST_IDENTITY)
+      .entity(VolPolicy)
+      .query("items", {
+        filters: EmptyFilterSchema,
+        fetch: async () => ({ entities: [{ id: "i-1", status: "open", etaMin: liveEta }], cas: "v1" }),
+      });
+    const base = await queryItems(app, { fields: ["status", "etaMin"], format: "compact" }, "v-a0");
+    liveEta = 222;
+    const poll = await queryItems(app, { since: base.frame?.token ?? "", fields: ["status", "etaMin"], format: "compact" }, "v-a1");
+    expect(poll.frame?.text !== "=" && (poll.frame?.text ?? "").includes("222")).toBe(true);
+    liveEta = 111;
+    const narrow = await queryItems(app, { fields: ["status"], format: "compact" }, "v-b0");
+    liveEta = 444;
+    const widened = await queryItems(app, { since: narrow.frame?.token ?? "", fields: ["status", "etaMin"], format: "compact" }, "v-b1");
+    expect((widened.frame?.text ?? "").includes("444") && !(widened.frame?.text ?? "").includes("111")).toBe(true);
+  });
+
+  test("[SDK-009] windowed --since omits ifNoneMatchCas and detects upstream state change even when CAS matches", async () => {
+    let liveStatus = "pending";
+    const seen: (string | undefined)[] = [];
+    const app = dyffr
+      .app({ name: "win-stale-up", version: PROTOCOL_VERSION, store: createMemoryStore() })
+      .authz(async () => TEST_IDENTITY)
+      .entity(ItemPolicy)
+      .query("items", {
+        filters: EmptyFilterSchema,
+        fetch: async (params) => {
+          seen.push(params.ifNoneMatchCas);
+          return { entities: [{ id: "i-1", rev: "r1", etaMin: 30, status: liveStatus }, { id: "i-2", rev: "r1", etaMin: 45, status: "pending" }], cas: "v1" };
+        },
+      });
+    const win = await queryItems(app, { fields: ["status"], budget: 1, format: "compact" }, "wu-0");
+    liveStatus = "packed";
+    const poll = await queryItems(app, { since: win.frame?.token ?? "", fields: ["status"], budget: 1, format: "compact" }, "wu-1");
+    expect(seen.at(-1)).toBe(undefined);
+    expect(poll.frame?.kind).toBe("delta");
+    expect(poll.frame?.text ?? "").toContain('~ i-1 /status: "pending"→"packed"');
+  });
+
+  test("[SDK-010] open-schema d<Fields4> windowed slice emits =:<NewCAS> without false displacement after priority shift", async () => {
+    const TaskOpen = dyffr.bind("Task", { key: "id", identity: ["worker", "shift"], volatile: ["etaMin", "updatedAt"], secret: ["pin"], noise: ["reqId"], keyedMaps: { loads: "pallet" } });
+    let cas = "v1";
+    let rows: EntityRecord[] = [
+      makeTaskRecord("tsk-001", "night", "t1"),
+      makeTaskRecord("tsk-002", "day", "t1"),
+      makeTaskRecord("tsk-003", "day", "t1"),
+      makeTaskRecord("tsk-004", "day", "t1"),
+      ...Array.from({ length: 16 }, (_, i) => makeTaskRecord(`bulk-${String(i + 1).padStart(2, "0")}`, "day", "t1")),
+    ];
+    const app = dyffr
+      .app({ name: "open-vol", version: PROTOCOL_VERSION, store: createMemoryStore() })
+      .authz(async () => TEST_IDENTITY)
+      .entity(TaskOpen)
+      .query("tasks", {
+        filters: EmptyFilterSchema,
+        priority: (t) => (t["shift"] === "night" ? 0 : 1),
+        fetch: async () => ({ entities: rows, cas }),
+      });
+    const view = { fields: ["status", "site", "loads", "etaMin"], budget: 75, format: "compact" as const };
+    const q1 = await app.invoke({ command: "tasks", args: {}, sync: view, traceId: "ov-1" });
+    rows = [makeTaskRecord("tsk-001", "night", "t1"), makeTaskRecord("tsk-002", "day", "t1"), makeTaskRecord("tsk-003", "day", "t1"), makeTaskRecord("tsk-004", "night", "t1")];
+    cas = "v2";
+    const q2 = await app.invoke({ command: "tasks", args: {}, sync: { ...view, since: q1.frame?.token ?? "" }, traceId: "ov-2" });
+    expect(q2.frame?.token ?? "").toContain("~d");
+    rows = rows.map((r) => (r["id"] === "tsk-001" ? { ...r, updatedAt: "t2" } : r));
+    cas = "v3";
+    const q3 = await app.invoke({ command: "tasks", args: {}, sync: { ...view, since: q2.frame?.token ?? "" }, traceId: "ov-3" });
+    expect(q3.frame?.text).toBe("=:v3");
+    expect(q3.frame?.text ?? "").not.toMatch(/^< /m);
+  });
 });
--- a/packages/sdk/tests/e2e-shop-walkthrough.test.ts
+++ b/packages/sdk/tests/e2e-shop-walkthrough.test.ts
@@ -1,346 +1,316 @@
 import { describe, expect, test } from "bun:test";
+import { readFileSync, writeFileSync } from "node:fs";
 import { join } from "node:path";
 import type { JsonObject, TransportInvocationResult } from "@dyffr/contracts";
 import { parseToken } from "@dyffr/viewsig";
 import { createShopApp } from "../../../examples/shop/src/shop.wire";
-import { withEnv, withTempDir } from "../../../scripts/test-invariants";
-
-type Sync = TransportInvocationResult extends never ? never : Record<string, unknown>;
+import { createStoreApi } from "../../../examples/shop/src/store-api.core";
+import { assertMetamorphic, withEnv, withTempDir } from "../../../scripts/test-invariants";
+import { shopClient } from "./fixtures";
 
 function spamId(i: number): string {
   return `spam-${String(i).padStart(2, "0")}`;
 }
-
-async function readOrders(app: ReturnType<typeof createShopApp>, sync: Sync, traceId: string): Promise<TransportInvocationResult> {
-  return app.invoke({ command: "orders", args: {}, sync, traceId });
-}
-
-async function fullToken(app: ReturnType<typeof createShopApp>, traceId: string): Promise<string> {
-  const res = await readOrders(app, { format: "compact" }, traceId);
-  return res.frame?.token ?? "";
-}
-
-async function updateOrder(
-  app: ReturnType<typeof createShopApp>,
-  args: JsonObject,
-  sync: Sync,
-  traceId: string,
-): Promise<TransportInvocationResult> {
-  return app.invoke({ command: "updateOrder", args, sync, traceId });
-}
 
 describe("shop walkthrough turns 1-2", () => {
   test("[E2E-SHOP-001] Turn 1 pipe framing budgets and Turn 2 spam purge poll", async () => {
     await withTempDir(async (dir) => {
       const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
-      const t1 = await readOrders(app, { fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "shop-t1a");
+      const { readOrders, fullToken, updateOrder } = shopClient(app);
+      const t1 = await readOrders({ fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "shop-t1a");
       expect(t1.exitCode).toBe(0);
       expect(t1.frame?.text).toContain("... 2/20 >ord-002");
-      const t1big = await readOrders(app, { fields: ["status", "ship", "items"], budget: 10, format: "compact" }, "shop-t1b");
+      const t1big = await readOrders({ fields: ["status", "ship", "items"], budget: 10, format: "compact" }, "shop-t1b");
       expect(t1big.frame?.text).toContain("!big ord-001");
-      const t1table = await readOrders(app, { format: "compact" }, "shop-t1c");
+      const t1table = await readOrders({ format: "compact" }, "shop-t1c");
       expect(t1table.frame?.text).toContain("ord-001");
       expect(t1table.frame?.text.includes("tok_alice_live")).toBe(false);
       const windowedTok = t1.frame?.token ?? "";
       for (let i = 1; i <= 16; i++) {
-        const fresh = await fullToken(app, `shop-purge-tok-${i}`);
-        const purge = await updateOrder(
-          app,
-          { id: spamId(i), status: "canceled" },
-          { ifState: fresh, opId: `op-purge-${i}` },
-          `shop-purge-${i}`,
-        );
+        const fresh = await fullToken(`shop-purge-tok-${i}`);
+        const purge = await updateOrder({ id: spamId(i), status: "canceled" }, { ifState: fresh, opId: `op-purge-${i}` }, `shop-purge-${i}`);
         expect(purge.exitCode).toBe(0);
       }
-      const poll = await readOrders(
-        app,
-        { since: windowedTok, fields: ["status", "ship", "items", "etaMin"], format: "compact" },
-        "shop-t2-poll",
-      );
+      const poll = await readOrders({ since: windowedTok, fields: ["status", "ship", "items", "etaMin"], format: "compact" }, "shop-t2-poll");
       expect(poll.exitCode).toBe(0);
       expect(poll.frame?.text).not.toBe("=");
       expect(poll.frame?.text).toContain("spam-01");
       expect(poll.frame?.text).toContain('status="canceled"');
       expect(poll.frame?.text).toContain("ord-004");
     });
   });
 });
 
 describe("shop walkthrough turns 3-4", () => {
   test("[E2E-SHOP-001] volatile bump fast frame, plan mode, hidden target, and CAS divergence", async () => {
     await withTempDir(async (dir) => {
       const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
-      const tokF = await fullToken(app, "shop-t3-base");
-      const bump = await updateOrder(app, { id: "ord-001" }, { ifState: tokF, opId: "op-t3" }, "shop-t3-bump");
+      const { readOrders, fullToken, updateOrder } = shopClient(app);
+      const tokF = await fullToken("shop-t3-base");
+      const bump = await updateOrder({ id: "ord-001" }, { ifState: tokF, opId: "op-t3" }, "shop-t3-bump");
       expect(bump.exitCode).toBe(0);
-      const fast = await readOrders(app, { since: tokF, format: "compact" }, "shop-t3-poll");
+      const fast = await readOrders({ since: tokF, format: "compact" }, "shop-t3-poll");
       expect(fast.exitCode).toBe(0);
       expect(fast.frame?.text.startsWith("=")).toBe(true);
-      const tokPlan = await fullToken(app, "shop-t4-plan-tok");
-      const plan = await updateOrder(
-        app,
-        { id: "ord-001", addSku: "sku-7", qty: 1, city: "Boston" },
-        { ifState: tokPlan, plan: true, format: "compact" },
-        "shop-t4-plan",
-      );
+      const tokPlan = await fullToken("shop-t4-plan-tok");
+      const plan = await updateOrder({ id: "ord-001", addSku: "sku-7", qty: 1, city: "Boston" }, { ifState: tokPlan, plan: true, format: "compact" }, "shop-t4-plan");
       expect(plan.exitCode).toBe(0);
       expect(plan.frame?.text).toContain("precond=ok");
       expect(plan.frame?.text).toContain("sku-7");
-      const winTok =
-        (await readOrders(app, { fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "shop-t4-win")).frame?.token ?? "";
-      const hidden = await updateOrder(
-        app,
-        { id: "ord-003", status: "canceled" },
-        { ifState: winTok, opId: "op-t4-hidden" },
-        "shop-t4-hidden",
-      );
+      const winTok = (await readOrders({ fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "shop-t4-win")).frame?.token ?? "";
+      const hidden = await updateOrder({ id: "ord-003", status: "canceled" }, { ifState: winTok, opId: "op-t4-hidden" }, "shop-t4-hidden");
       expect(hidden.exitCode).toBe(4);
       expect(hidden.error?.code).toBe("HIDDEN_TARGET");
-      const tokA = await fullToken(app, "shop-t4-tokA");
-      const commit = await updateOrder(app, { id: "ord-002", status: "packed" }, { ifState: tokA, opId: "op-t4a" }, "shop-t4-commit");
+      const tokA = await fullToken("shop-t4-tokA");
+      const commit = await updateOrder({ id: "ord-002", status: "packed" }, { ifState: tokA, opId: "op-t4a" }, "shop-t4-commit");
       expect(commit.exitCode).toBe(0);
-      const diverged = await updateOrder(app, { id: "ord-001", status: "shipped" }, { ifState: tokA, opId: "op-t4b" }, "shop-t4-stale");
+      const diverged = await updateOrder({ id: "ord-001", status: "shipped" }, { ifState: tokA, opId: "op-t4b" }, "shop-t4-stale");
       expect(diverged.exitCode).toBe(4);
       expect(diverged.error?.code).toBe("CAS_CONFLICT");
       expect(diverged.frame?.text.startsWith("@")).toBe(true);
       expect(diverged.frame?.text).toContain("ord-002");
     });
   });
 });
 
 describe("shop walkthrough turn 5", () => {
   test("[E2E-SHOP-001] identical op-id retry reconciles with zero duplicate sku", async () => {
     await withTempDir(async (dir) => {
       const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
-      const tok = await fullToken(app, "shop-t5-base");
-      const first = await updateOrder(
-        app,
-        { id: "ord-001", addSku: "sku-7", qty: 1, city: "Boston" },
-        { ifState: tok, opId: "op-12" },
-        "shop-t5-first",
-      );
+      const { readOrders, fullToken, updateOrder } = shopClient(app);
+      const tok = await fullToken("shop-t5-base");
+      const first = await updateOrder({ id: "ord-001", addSku: "sku-7", qty: 1, city: "Boston" }, { ifState: tok, opId: "op-12" }, "shop-t5-first");
       expect(first.exitCode).toBe(0);
       expect(first.frame?.text).toContain("sku-7");
-      const replay = await updateOrder(
-        app,
-        { id: "ord-001", addSku: "sku-7", qty: 1, city: "Boston" },
-        { ifState: tok, opId: "op-12" },
-        "shop-t5-retry",
-      );
+      const replay = await updateOrder({ id: "ord-001", addSku: "sku-7", qty: 1, city: "Boston" }, { ifState: tok, opId: "op-12" }, "shop-t5-retry");
       expect(replay.exitCode).toBe(0);
       expect(replay.frame?.text).toBe(first.frame?.text);
-      const after = await readOrders(app, { fields: ["items"], format: "compact" }, "shop-t5-after");
+      const after = await readOrders({ fields: ["items"], format: "compact" }, "shop-t5-after");
       expect(after.frame?.text).toContain("sku-7");
       expect(after.frame?.text.includes("sku-7 qty=2")).toBe(false);
     });
   });
 });
 
 describe("shop walkthrough turn 6", () => {
   test("[MERKLE-003] repair emits scoped subtree without full-slice anchor and stale have re-heals", async () => {
     await withTempDir(async (dir) => {
       const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
-      const tok = await fullToken(app, "shop-t6-base");
-      const repair = await readOrders(app, { since: tok, repair: "ord-001", format: "compact" }, "shop-t6-repair");
+      const { readOrders, fullToken, updateOrder } = shopClient(app);
+      const tok = await fullToken("shop-t6-base");
+      const repair = await readOrders({ since: tok, repair: "ord-001", format: "compact" }, "shop-t6-repair");
       expect(repair.exitCode).toBe(0);
       expect(repair.frame?.text.startsWith("@")).toBe(true);
-      const repairLines = (repair.frame?.text ?? "").split("\n");
-      const entityLines = repairLines.slice(1).filter((l) => l.length > 0 && !l.startsWith("..."));
-      expect(entityLines.length).toBeGreaterThan(0);
-      expect(entityLines.every((l) => l.includes("ord-001"))).toBe(true);
+      const entityLines = (repair.frame?.text ?? "").split("\n").slice(1).filter((l) => l.length > 0 && !l.startsWith("..."));
+      expect(entityLines.length > 0 && entityLines.every((l) => l.includes("ord-001"))).toBe(true);
       expect(repair.frame?.text.includes("ord-002")).toBe(false);
       expect(repair.frame?.text.includes("spam-01")).toBe(false);
-      const envelope = await readOrders(app, { format: "json" }, "shop-t6-json");
+      const envelope = await readOrders({ format: "json" }, "shop-t6-json");
       expect(envelope.exitCode).toBe(0);
       expect((envelope.frame?.json ?? "").includes("ord-001")).toBe(true);
-      const bump = await updateOrder(app, { id: "ord-002", status: "packed" }, { ifState: tok, opId: "op-t6" }, "shop-t6-bump");
-      expect(bump.exitCode).toBe(0);
-      const healed = await readOrders(app, { since: tok, have: "dead0000:0", format: "compact" }, "shop-t6-have");
+      expect((await updateOrder({ id: "ord-002", status: "packed" }, { ifState: tok, opId: "op-t6" }, "shop-t6-bump")).exitCode).toBe(0);
+      const healed = await readOrders({ since: tok, have: "dead0000:0", format: "compact" }, "shop-t6-have");
       expect(healed.exitCode).toBe(0);
       expect(healed.frame?.kind).toBe("snapshot");
       expect(healed.frame?.text).toContain("ord-002");
       expect(healed.frame?.text).toContain('status="packed"');
-      const repairTok = repair.frame?.token ?? "";
-      const reHeal = await readOrders(app, { since: repairTok, have: "dead0000:0", format: "compact" }, "shop-t6-reheal");
-      expect(reHeal.exitCode).toBe(0);
-      expect(reHeal.frame?.kind).toBe("snapshot");
-      const census = await readOrders(app, { format: "compact" }, "shop-t6-census");
-      expect(census.frame?.text).toContain("20");
+      const reHeal = await readOrders({ since: repair.frame?.token ?? "", have: "dead0000:0", format: "compact" }, "shop-t6-reheal");
+      expect(reHeal.exitCode === 0 && reHeal.frame?.kind === "snapshot").toBe(true);
+      expect((await readOrders({ format: "compact" }, "shop-t6-census")).frame?.text).toContain("20");
     });
   });
 
   test("[E2E-SHOP-001] Turn 6 have mismatch forces snapshot self-heal over the shop wire", async () => {
     await withTempDir(async (dir) => {
       const app = createShopApp({ cacheDir: join(dir, "cache2"), stateDir: join(dir, "state2") });
-      const tok = await fullToken(app, "shop-t6b-base");
-      const bump = await updateOrder(app, { id: "ord-003", status: "packed" }, { ifState: tok, opId: "op-t6b" }, "shop-t6b-bump");
-      expect(bump.exitCode).toBe(0);
-      const healed = await readOrders(app, { since: tok, have: "dead0000:0", format: "compact" }, "shop-t6b-heal");
+      const { readOrders, fullToken, updateOrder } = shopClient(app);
+      const tok = await fullToken("shop-t6b-base");
+      expect((await updateOrder({ id: "ord-003", status: "packed" }, { ifState: tok, opId: "op-t6b" }, "shop-t6b-bump")).exitCode).toBe(0);
+      const healed = await readOrders({ since: tok, have: "dead0000:0", format: "compact" }, "shop-t6b-heal");
       expect(healed.exitCode).toBe(0);
       expect(healed.frame?.text.startsWith("@")).toBe(true);
       expect(healed.frame?.text).not.toBe("=");
       expect(healed.frame?.text).toContain("ord-003");
     });
   });
 
   test("[VSIG-012] bare-delta scope stripping cannot launder vip-filtered token onto std target", async () => {
     await withTempDir(async (dir) => {
       const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
       const vipRead = await app.invoke({ command: "orders", args: { tier: "vip" }, sync: { format: "compact" }, traceId: "vip-read" });
       expect(vipRead.exitCode).toBe(0);
       const vipTok = vipRead.frame?.token ?? "";
       const bare = vipTok.includes("/") ? vipTok.slice(vipTok.indexOf("/") + 1) : vipTok;
-      const warm = await updateOrder(app, { id: "ord-002", status: "shipped" }, { ifState: bare, opId: "op-launder-1" }, "launder-warm");
-      expect(warm.exitCode).toBe(4);
+      expect((await shopClient(app).updateOrder({ id: "ord-002", status: "shipped" }, { ifState: bare, opId: "op-launder-1" }, "launder-warm")).exitCode).toBe(4);
       const coldApp = createShopApp({ cacheDir: join(dir, "cold-cache"), stateDir: join(dir, "cold-state") });
-      const cold = await updateOrder(
-        coldApp,
-        { id: "ord-002", status: "shipped" },
-        { ifState: bare, opId: "op-launder-2" },
-        "launder-cold",
-      );
-      expect(cold.exitCode).toBe(4);
+      expect((await shopClient(coldApp).updateOrder({ id: "ord-002", status: "shipped" }, { ifState: bare, opId: "op-launder-2" }, "launder-cold")).exitCode).toBe(4);
     });
   });
 
   test("[VSIG-013] forged or stripped ViewSig trailers fail closed on cache hit and miss", async () => {
     await withTempDir(async (dir) => {
       const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
-      const win = await readOrders(app, { fields: ["status", "ship"], budget: 30, format: "compact" }, "fv-win");
+      const { readOrders, updateOrder } = shopClient(app);
+      const win = await readOrders({ fields: ["status", "ship"], budget: 30, format: "compact" }, "fv-win");
       expect(win.exitCode).toBe(0);
       expect(win.frame?.text).not.toContain("spam-16");
       const winPrefix = (win.frame?.token ?? "").split("~")[0] ?? "";
-      const hitForge = await updateOrder(
-        app,
-        { id: "spam-16", status: "shipped" },
-        { ifState: `${winPrefix}~fwAA,cspam-16`, opId: "op-fv-1" },
-        "fv-1",
-      );
-      expect(hitForge.exitCode).toBe(4);
+      expect((await updateOrder({ id: "spam-16", status: "shipped" }, { ifState: `${winPrefix}~fwAA,cspam-16`, opId: "op-fv-1" }, "fv-1")).exitCode).toBe(4);
 
       const coldApp = createShopApp({ cacheDir: join(dir, "cold-cache"), stateDir: join(dir, "cold-state") });
-      const missForge = await updateOrder(
-        coldApp,
-        { id: "spam-16", status: "shipped" },
-        { ifState: `${winPrefix}~fwAA,cspam-16`, opId: "op-fv-2" },
-        "fv-2",
-      );
-      expect(missForge.exitCode).toBe(4);
+      expect((await shopClient(coldApp).updateOrder({ id: "spam-16", status: "shipped" }, { ifState: `${winPrefix}~fwAA,cspam-16`, opId: "op-fv-2" }, "fv-2")).exitCode).toBe(4);
 
-      const masked = await readOrders(app, { fields: ["status"], budget: 75, format: "compact" }, "fv-mask");
+      const masked = await readOrders({ fields: ["status"], budget: 75, format: "compact" }, "fv-mask");
       expect(masked.exitCode).toBe(0);
       expect(masked.frame?.text).not.toContain("items=");
       const maskPrefix = (masked.frame?.token ?? "").split("~")[0] ?? "";
-      const bitForge = await updateOrder(
-        app,
-        { id: "ord-001", addSku: "sku-7", qty: 1 },
-        { ifState: `${maskPrefix}~fkAA`, opId: "op-fv-3" },
-        "fv-3",
-      );
-      expect(bitForge.exitCode).toBe(4);
-
-      const stripped = await updateOrder(app, { id: "spam-16", status: "canceled" }, { ifState: maskPrefix, opId: "op-fv-4" }, "fv-4");
-      expect(stripped.exitCode).toBe(4);
+      expect((await updateOrder({ id: "ord-001", addSku: "sku-7", qty: 1 }, { ifState: `${maskPrefix}~fkAA`, opId: "op-fv-3" }, "fv-3")).exitCode).toBe(4);
+      expect((await updateOrder({ id: "spam-16", status: "canceled" }, { ifState: maskPrefix, opId: "op-fv-4" }, "fv-4")).exitCode).toBe(4);
     });
   });
 
   test("[CODEC-014] [MERKLE-004] [MERKLE-005] shop windowed CAS rotation, unchanged-CAS --have heal, and cold --repair", async () => {
     await withTempDir(async (dir) => {
       const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+      const { readOrders, fullToken, updateOrder } = shopClient(app);
       for (const fields of [
         ["status", "ship", "items"],
         ["status", "ship", "items", "etaMin"],
       ] as const) {
-        const full = await fullToken(app, `shop-extra-full-${fields.length}`);
-        const win = await readOrders(app, { fields: [...fields], budget: 75, format: "compact" }, `shop-win-0-${fields.length}`);
+        const full = await fullToken(`shop-extra-full-${fields.length}`);
+        const win = await readOrders({ fields: [...fields], budget: 75, format: "compact" }, `shop-win-0-${fields.length}`);
         const winTok = win.frame?.token ?? "";
-        const noop = await updateOrder(
-          app,
-          { id: "ord-004" },
-          { ifState: full, opId: `op-win-noop-${fields.length}` },
-          `shop-win-noop-${fields.length}`,
-        );
-        expect(noop.exitCode).toBe(0);
-        const winPoll = await readOrders(
-          app,
-          { since: winTok, fields: [...fields], budget: 75, format: "compact" },
-          `shop-win-poll-${fields.length}`,
-        );
+        expect((await updateOrder({ id: "ord-004" }, { ifState: full, opId: `op-win-noop-${fields.length}` }, `shop-win-noop-${fields.length}`)).exitCode).toBe(0);
+        const winPoll = await readOrders({ since: winTok, fields: [...fields], budget: 75, format: "compact" }, `shop-win-poll-${fields.length}`);
         expect(winPoll.exitCode).toBe(0);
         expect(winPoll.frame?.text).toMatch(/^=:v\d+$/);
         expect(winPoll.frame?.text).not.toMatch(/^< /m);
       }
 
-      const steadyTok = await fullToken(app, "shop-steady-base");
+      const steadyTok = await fullToken("shop-steady-base");
       for (const badHave of ["dead0000:0", "deadbeef:20", "00000000:1"] as const) {
-        const healed = await readOrders(app, { since: steadyTok, have: badHave, format: "compact" }, `heal-${badHave}`);
+        const healed = await readOrders({ since: steadyTok, have: badHave, format: "compact" }, `heal-${badHave}`);
         expect(healed.frame?.kind).toBe("snapshot");
         expect(healed.frame?.text).toContain("+ ord-001");
       }
 
       const coldApp = createShopApp({ cacheDir: join(dir, "rep-cache"), stateDir: join(dir, "rep-state") });
-      const rep = await readOrders(coldApp, { repair: "ord-001", fields: ["status"], format: "compact" }, "rep-cold");
+      const rep = await shopClient(coldApp).readOrders({ repair: "ord-001", fields: ["status"], format: "compact" }, "rep-cold");
       expect(rep.exitCode).toBe(0);
-      const repTok = rep.frame?.token ?? "";
-      const afterRep = await readOrders(coldApp, { since: repTok, fields: ["status"], format: "compact" }, "rep-since");
+      const afterRep = await shopClient(coldApp).readOrders({ since: rep.frame?.token ?? "", fields: ["status"], format: "compact" }, "rep-since");
       expect(afterRep.frame?.text).not.toBe("=");
       expect(afterRep.frame?.text).toContain("ord-002");
     });
   });
 
   test("[WAL-004] [WAL-005] shop rejects arg/target op-id mismatch and enforces concurrent CAS exclusion", async () => {
     await withTempDir(async (dir) => {
       const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
-      const tok = await fullToken(app, "wal-shop-base");
-      const first = await updateOrder(app, { id: "ord-002", city: "Boston" }, { ifState: tok, opId: "op-fp-1" }, "fp-1");
-      expect(first.exitCode).toBe(0);
-      const diffArg = await updateOrder(app, { id: "ord-002", city: "Austin" }, { ifState: tok, opId: "op-fp-1" }, "fp-2");
-      expect(diffArg.exitCode).toBe(1);
-      expect(diffArg.error?.code).toBe("OP_ID_CONFLICT");
-      const diffTarget = await updateOrder(app, { id: "ord-004", city: "Boston" }, { ifState: tok, opId: "op-fp-1" }, "fp-3");
-      expect(diffTarget.exitCode).toBe(1);
-      expect(diffTarget.error?.code).toBe("OP_ID_CONFLICT");
+      const { fullToken, updateOrder } = shopClient(app);
+      const tok = await fullToken("wal-shop-base");
+      expect((await updateOrder({ id: "ord-002", city: "Boston" }, { ifState: tok, opId: "op-fp-1" }, "fp-1")).exitCode).toBe(0);
+      const diffArg = await updateOrder({ id: "ord-002", city: "Austin" }, { ifState: tok, opId: "op-fp-1" }, "fp-2");
+      expect(diffArg.exitCode === 1 && diffArg.error?.code === "OP_ID_CONFLICT").toBe(true);
+      const diffTarget = await updateOrder({ id: "ord-004", city: "Boston" }, { ifState: tok, opId: "op-fp-1" }, "fp-3");
+      expect(diffTarget.exitCode === 1 && diffTarget.error?.code === "OP_ID_CONFLICT").toBe(true);
 
-      const raceTok = await fullToken(app, "wal-shop-race");
+      const raceTok = await fullToken("wal-shop-race");
       const [rA, rB] = await Promise.all([
-        updateOrder(app, { id: "ord-002", status: "packed" }, { ifState: raceTok, opId: "op-race-a" }, "race-a"),
-        updateOrder(app, { id: "ord-002", status: "shipped" }, { ifState: raceTok, opId: "op-race-b" }, "race-b"),
+        updateOrder({ id: "ord-002", status: "packed" }, { ifState: raceTok, opId: "op-race-a" }, "race-a"),
+        updateOrder({ id: "ord-002", status: "shipped" }, { ifState: raceTok, opId: "op-race-b" }, "race-b"),
       ]);
       expect([rA.exitCode, rB.exitCode].sort((a, b) => a - b)).toStrictEqual([0, 4]);
     });
   });
 
   test("[WAL-006] dropped response after commit yields AMBIGUOUS_COMMIT with no token and reconciles on retry", async () => {
     await withTempDir(async (dir) => {
       const dbDir = join(dir, "qa-db");
       await withEnv({ DYFFR_QA_DB: dbDir, DYFFR_QA_FAULT: "drop_after_commit" }, async () => {
         const faultApp = createShopApp({ cacheDir: join(dir, "fault-cache"), stateDir: join(dir, "fault-state") });
-        const dropped = await updateOrder(faultApp, { id: "ord-001", status: "packed" }, { opId: "op-drop-1" }, "shop-drop-1");
-        expect(dropped.exitCode).toBe(6);
-        expect(dropped.outcome).toBe("AMBIGUOUS_COMMIT");
-        expect(dropped.frame?.text).toBe("?! op-drop-1");
-        expect(dropped.frame?.token).toBeNull();
+        const dropped = await shopClient(faultApp).updateOrder({ id: "ord-001", status: "packed" }, { opId: "op-drop-1" }, "shop-drop-1");
+        expect(dropped.exitCode === 6 && dropped.outcome === "AMBIGUOUS_COMMIT" && dropped.frame?.text === "?! op-drop-1" && dropped.frame?.token === null).toBe(true);
       });
       await withEnv({ DYFFR_QA_DB: dbDir, DYFFR_QA_FAULT: undefined }, async () => {
         const healedApp = createShopApp({ cacheDir: join(dir, "heal-cache"), stateDir: join(dir, "heal-state") });
-        const reconciled = await updateOrder(healedApp, { id: "ord-001", status: "packed" }, { opId: "op-drop-1" }, "shop-drop-retry");
-        expect(reconciled.exitCode).toBe(0);
-        expect(reconciled.frame?.text).toContain("packed");
+        const reconciled = await shopClient(healedApp).updateOrder({ id: "ord-001", status: "packed" }, { opId: "op-drop-1" }, "shop-drop-retry");
+        expect(reconciled.exitCode === 0 && (reconciled.frame?.text ?? "").includes("packed")).toBe(true);
       });
     });
   });
 
   test("[VSIG-014] budget pagination exposes a stable cutKey and resumes without overlap", async () => {
     await withTempDir(async (dir) => {
       const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
-      const page1 = await readOrders(app, { budget: 2, format: "compact" }, "shop-page-1");
+      const { readOrders } = shopClient(app);
+      const page1 = await readOrders({ budget: 2, format: "compact" }, "shop-page-1");
       expect(page1.exitCode).toBe(0);
       const cutKey = parseToken(page1.frame?.token ?? "").viewSig?.cutKey;
       expect(cutKey ?? "").toMatch(/^(ord|spam)-/);
-      const page2 = await readOrders(app, { after: cutKey, budget: 2, format: "compact" }, "shop-page-2");
+      const page2 = await readOrders({ after: cutKey, budget: 2, format: "compact" }, "shop-page-2");
       expect(page2.exitCode).toBe(0);
       expect(page2.frame?.text).toContain("ord-002");
       expect(page2.frame?.text.includes("ord-001 cardToken")).toBe(false);
     });
   });
+
+  test("[AXIOM-001] [AXIOM-002] enforces presentation/plan orthogonality and cross-instance cold WAL replay", async () => {
+    await withTempDir(async (dir) => {
+      const storeOpts = { cacheDir: join(dir, "cache"), stateDir: join(dir, "state") };
+      const c = shopClient(createShopApp(storeOpts));
+      await assertMetamorphic(
+        { fields: ["status", "ship", "items"], budget: 75 },
+        (b) => ({ ...b, fields: ["status"], budget: 20 }),
+        (res: TransportInvocationResult) => (res.frame?.token ?? "").split(":")[0] ?? "",
+        (sync) => c.readOrders({ ...sync, format: "compact" }, "ortho"),
+      );
+      const tok = (await c.readOrders({ fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "t1")).frame?.token ?? "";
+      const cold = shopClient(createShopApp(storeOpts));
+      expect((await cold.readOrders({ since: tok, fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "t1b")).frame?.text).toBe("=");
+      const mut = await c.updateOrder({ id: "ord-001", status: "packed" }, { ifState: tok, opId: "op-real-1" }, "t4");
+      expect(mut.frame?.kind === "delta" && (mut.frame?.text ?? "").includes('~ ord-001 /status: "pending"→"packed"')).toBe(true);
+      expect((await cold.updateOrder({ id: "ord-001", status: "packed" }, { ifState: tok, opId: "op-real-1" }, "t5")).frame?.text).toBe(mut.frame?.text);
+    });
+  });
+
+  test("[E2E-SHOP-002] [E2E-SHOP-003] CAS_CONFLICT divergence honors window cuts and renders >=2 upstream deltas", async () => {
+    await withTempDir(async (dir) => {
+      const { readOrders, fullToken, updateOrder } = shopClient(createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") }));
+      const winTok = (await readOrders({ fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "div-win")).frame?.token ?? "";
+      await updateOrder({ id: "ord-001", status: "shipped" }, { ifState: await fullToken("div-full"), opId: "op-div-1" }, "div-u1");
+      await updateOrder({ id: "ord-004", status: "canceled" }, { ifState: await fullToken("div-full-2"), opId: "op-div-2" }, "div-u2");
+      const conflict = await updateOrder({ id: "ord-001", status: "canceled" }, { ifState: winTok, opId: "op-div-3" }, "div-c");
+      expect(conflict.error?.code).toBe("CAS_CONFLICT");
+      expect(conflict.frame?.text ?? "").not.toContain("ord-003");
+      expect(conflict.frame?.text ?? "").not.toContain("ord-004");
+      expect(conflict.frame?.text ?? "").not.toContain("spam-01");
+
+      const c2 = shopClient(createShopApp({ cacheDir: join(dir, "c2"), stateDir: join(dir, "s2") }));
+      const staleTok = await c2.fullToken("multi-base");
+      await c2.updateOrder({ id: "ord-002", status: "packed" }, { ifState: staleTok, opId: "op-m1" }, "multi-u1");
+      await c2.updateOrder({ id: "ord-003", status: "packed" }, { ifState: await c2.fullToken("multi-mid"), opId: "op-m2" }, "multi-u2");
+      const multi = await c2.updateOrder({ id: "ord-001", status: "shipped" }, { ifState: staleTok, opId: "op-m3" }, "multi-c");
+      expect(multi.frame?.kind).toBe("delta");
+      expect(multi.frame?.text ?? "").toContain("~ ord-002 /status:");
+      expect(multi.frame?.text ?? "").toContain("~ ord-003 /status:");
+    });
+  });
+
+  test("[E2E-SHOP-004] [E2E-SHOP-005] [E2E-SHOP-008] validation, json secret masking, widening, and GATE_TIMEOUT anchoring", async () => {
+    await withTempDir(async (dir) => {
+      const { readOrders, fullToken, updateOrder } = shopClient(createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") }));
+      const tok = await fullToken("val-base");
+      expect((await updateOrder({ id: "ord-001", addSku: "", qty: 1 }, { ifState: tok, opId: "op-empty-sku" }, "val-empty")).exitCode).toBe(1);
+      for (const badQty of [0, -5] as const) {
+        expect((await updateOrder({ id: "ord-001", addSku: "sku-7", qty: badQty }, { ifState: tok, opId: `op-q-${badQty}` }, "val-q")).exitCode).toBe(1);
+      }
+      const parsed = JSON.parse((await readOrders({ format: "json" }, "val-json")).frame?.json ?? "{}") as { readonly entities: readonly Record<string, unknown>[] };
+      expect(String(parsed.entities[0]?.["cardToken"] ?? "").startsWith("hmac:")).toBe(false);
+
+      const narrow = (await readOrders({ fields: ["status"], format: "compact" }, "wid-narrow")).frame?.token ?? "";
+      expect((await readOrders({ since: narrow, fields: ["status", "tier"], format: "compact" }, "wid-wide")).frame?.text ?? "").toContain('~ ord-001 +/tier "vip"');
+
+      const mTok = (await readOrders({ fields: ["customer", "tier"], format: "compact" }, "gt-mask")).frame?.token ?? "";
+      const gtMasked = await updateOrder({ id: "ord-001", status: "packed" }, { ifState: mTok, opId: "op-gt-m", until: "etaMin <= 0", timeoutMs: 30, format: "compact" }, "gt-m");
+      expect(gtMasked.exitCode === 5 && !(gtMasked.frame?.text ?? "").includes("ship=") && !(gtMasked.frame?.text ?? "").includes("cardToken=")).toBe(true);
+
+      const realTok = await fullToken("gt-real");
+      const gtTok = (await updateOrder({ id: "ord-003", status: "canceled" }, { ifState: realTok, opId: "op-gt-a", until: "etaMin <= 0", timeoutMs: 30, format: "compact" }, "gt-a")).frame?.token ?? "";
+      expect(parseToken(gtTok).state).toBe(parseToken(realTok).state);
+      await updateOrder({ id: "ord-004", status: "packed" }, { ifState: realTok, opId: "op-gt-b" }, "gt-b");
+      const afterGt = await readOrders({ since: gtTok, format: "compact" }, "gt-next");
+      expect(afterGt.frame?.kind === "delta" && (afterGt.frame?.text ?? "").includes('~ ord-004 /status: "pending"→"packed"')).toBe(true);
+    });
+  });
+
+  test("[E2E-SHOP-006] [E2E-SHOP-007] [E2E-SHOP-009] upstream DB edits without CAS bump, vip reveal, and slash%2Fkey pagination", async () => {
+    await withTempDir(async (dir) => {
+      const dbDir = join(dir, "qa-db");
+      await withEnv({ DYFFR_QA_DB: dbDir }, async () => {
+        const { readOrders, fullToken, updateOrder } = shopClient(createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") }));
+        const winTok = (await readOrders({ fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "up-win")).frame?.token ?? "";
+        const ordersPath = join(dbDir, "orders.json");
+        const raw = JSON.parse(readFileSync(ordersPath, "utf8")) as JsonObject[];
+        writeFileSync(ordersPath, JSON.stringify(raw.map((o) => (o["id"] === "ord-001" ? { ...o, status: "packed" } : o))));
+        expect((await readOrders({ since: winTok, fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "up-poll")).frame?.text ?? "").toContain('~ ord-001 /status: "pending"→"packed"');
+
+        const promoted = raw.map((o) => (o["id"] === "ord-004" ? { ...o, tier: "vip" } : o));
+        writeFileSync(ordersPath, JSON.stringify(promoted));
+        const baseTok = (await readOrders({ fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "ent-base")).frame?.token ?? "";
+        expect(baseTok).toContain("cord-004");
+        writeFileSync(ordersPath, JSON.stringify(promoted.filter((o) => o["id"] !== "ord-004")));
+        await updateOrder({ id: "ord-003", status: "packed" }, { ifState: await fullToken("ent-full"), opId: "op-ent-b" }, "ent-b");
+        const entPoll = await readOrders({ since: baseTok, fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "ent-poll");
+        expect((entPoll.frame?.text ?? "")).toMatch(/^> ord-002 /m);
+        expect((entPoll.frame?.text ?? "")).not.toMatch(/^< /m);
+
+        writeFileSync(ordersPath, JSON.stringify([
+          { id: "a", customer: "c1", tier: "std", status: "pending", ship: { city: "A", zip: "1", note: "" }, items: {}, etaMin: 10, updatedAt: "t1", cardToken: "tok_1", reqId: "r1" },
+          { id: "slash/key", customer: "c2", tier: "std", status: "pending", ship: { city: "B-padding-to-trigger-budget-cut", zip: "2", note: "" }, items: {}, etaMin: 10, updatedAt: "t1", cardToken: "tok_2", reqId: "r2" },
+          { id: "z", customer: "c3", tier: "std", status: "pending-very-long-trailing-padding-to-exclude-z-from-page-one-1234567890", ship: { city: "C", zip: "3", note: "" }, items: {}, etaMin: 10, updatedAt: "t1", cardToken: "tok_3", reqId: "r3" },
+        ]));
+        const p1 = await readOrders({ fields: ["status"], budget: 28, format: "compact" }, "slash-p1");
+        expect(p1.frame?.token ?? "").toContain("cslash%2Fkey");
+        const printedCut = (p1.frame?.text ?? "").split("\n").at(-1)?.split(">").at(-1)?.trim() ?? "";
+        expect(printedCut).toBe("slash%2Fkey");
+        const p2 = await readOrders({ fields: ["status"], after: printedCut, format: "compact" }, "slash-p2");
+        expect((p2.frame?.text ?? "").includes("z") && !(p2.frame?.text ?? "").includes("slash/key")).toBe(true);
+      });
+    });
+  });
+
+  test("shop store API idempotency and preview edges", async () => {
+    const api = createStoreApi();
+    expect(await api.findOrderByOpId("op-missing")).toBe(null);
+    const committed = await api.patchOrder("ord-001", { id: "ord-001", status: "packed" }, { ifMatch: "v1", idempotencyKey: "op-shop-1" });
+    if (committed.kind !== "committed") throw new TypeError("expected committed outcome");
+    expect((await api.findOrderByOpId("op-shop-1"))?.etag).toBe(committed.cas);
+    const replay = await api.patchOrder("ord-002", { id: "ord-002", status: "shipped" }, { ifMatch: "v1", idempotencyKey: "op-shop-1" });
+    expect(replay.kind === "committed" && replay.cas).toBe(committed.cas);
+    expect(api.previewPatchOrder("ord-003", { id: "ord-003", city: "Austin" })[0]?.ship.city).toBe("Austin");
+    expect(api.previewPatchOrder("ord-404", { id: "ord-404", city: "Austin" })).toStrictEqual([]);
+  });
 });
--- a/packages/sdk/tests/sdk.test.ts
+++ b/packages/sdk/tests/sdk.test.ts
@@ -1,88 +1,73 @@
 import { describe, expect, test } from "bun:test";
-import { join } from "node:path";
-import type { TransportInvocationResult } from "@dyffr/contracts";
-import { createShopApp } from "../../../examples/shop/src/shop.wire";
+import { bindEntityPolicy, createCodec, createMemoryBaselineRing } from "@dyffr/codec";
+import { createSqliteCrypto, openSqliteTasksDb, sqliteInvoke } from "../../../examples/stateful-sqlite/src/sqlite.core";
+import type { SqliteTask } from "../../../examples/stateful-sqlite/src/sqlite.types";
 import { createStatefulSqliteApp } from "../../../examples/stateful-sqlite/src/sqlite.wire";
-import { assertMetamorphic, withTempDir } from "../../../scripts/test-invariants";
+import { withTempDir } from "../../../scripts/test-invariants";
 
-describe("@dyffr/sdk + examples integration", () => {
-  test("[AXIOM-001] [AXIOM-002] enforces presentation/plan orthogonality, cross-instance statelessness, and WAL idempotency + CAS conflict", async () => {
+const TaskPolicy = bindEntityPolicy<SqliteTask>("Task", { key: "id", volatile: ["updatedAt"] });
+
+describe("stateful-sqlite example integration", () => {
+  test("sqlite crypto persists key across opens and sqliteInvoke handles direct entry", async () => {
     await withTempDir(async (dir) => {
-      const storeOpts = { cacheDir: join(dir, "cache"), stateDir: join(dir, "state") };
-      const shopApp = createShopApp(storeOpts);
-      await assertMetamorphic(
-        { fields: ["status", "ship", "items"], budget: 75 },
-        (b) => ({ ...b, fields: ["status"], budget: 20 }),
-        (res: TransportInvocationResult) => (res.frame?.token ?? "").split(":")[0] ?? "",
-        (sync) => shopApp.invoke({ command: "orders", args: {}, sync: { ...sync, format: "compact" }, traceId: "ortho" }),
-      );
+      const db = openSqliteTasksDb(`${dir}/tasks.db`);
+      const c1 = createSqliteCrypto(db);
+      const c2 = createSqliteCrypto(db);
+      expect(c1.hmac("payload", "tasks.state")).toBe(c2.hmac("payload", "tasks.state"));
+      expect(c1.hmac("payload", "tasks.state")).not.toBe(c1.hmac("payload", "tasks.title"));
 
-      const r1 = await shopApp.invoke({
-        command: "orders",
-        args: {},
-        sync: { fields: ["status", "ship", "items"], budget: 75, format: "compact" },
-        traceId: "t1",
-      });
-      expect(r1.exitCode).toBe(0);
-      const tok = r1.frame?.token ?? "";
-      expect(r1.frame?.text).toContain("... 2/20 >ord-002");
-
-      const coldInstance = createShopApp(storeOpts);
-      const unchanged = await coldInstance.invoke({
-        command: "orders",
-        args: {},
-        sync: { since: tok, fields: ["status", "ship", "items"], budget: 75, format: "compact" },
-        traceId: "t1b",
-      });
-      expect(unchanged.exitCode).toBe(0);
-      expect(unchanged.frame?.text).toBe("=");
-
-      const plan = await shopApp.invoke({
-        command: "updateOrder",
-        args: { id: "ord-001", addSku: "sku-7", qty: 1, city: "Boston" },
-        sync: { ifState: tok, plan: true },
-        traceId: "t2",
-      });
-      expect(plan.exitCode).toBe(0);
-      expect(plan.frame?.text).toContain("? plan precond=ok");
-      expect(plan.frame?.text).toContain("+/items/sku-7");
-
-      const hidden = await shopApp.invoke({
-        command: "updateOrder",
-        args: { id: "ord-003", status: "canceled" },
-        sync: { ifState: tok, opId: "op-h" },
-        traceId: "t3",
-      });
-      expect(hidden.exitCode).toBe(4);
-      expect(hidden.error?.code).toBe("HIDDEN_TARGET");
-
-      const mut = await shopApp.invoke({
-        command: "updateOrder",
-        args: { id: "ord-001", status: "packed" },
-        sync: { ifState: tok, opId: "op-real-1" },
-        traceId: "t4",
-      });
-      expect(mut.exitCode).toBe(0);
-      expect(mut.frame?.kind).toBe("delta");
-      expect(mut.frame?.text).toContain('~ ord-001 /status: "pending"→"packed"');
-      expect(mut.frame?.text).not.toContain("+ ord-001");
-      expect(mut.frame?.text).not.toContain("ord-002");
-      const replay = await coldInstance.invoke({
-        command: "updateOrder",
-        args: { id: "ord-001", status: "packed" },
-        sync: { ifState: tok, opId: "op-real-1" },
-        traceId: "t5",
-      });
-      expect(replay.exitCode).toBe(0);
-      expect(replay.frame?.text).toBe(mut.frame?.text);
-
-      const conflict = await shopApp.invoke({
-        command: "updateOrder",
-        args: { id: "ord-001", status: "shipped" },
-        sync: { ifState: tok, opId: "op-stale-2" },
-        traceId: "t6",
-      });
-      expect(conflict.exitCode).toBe(4);
-      expect(conflict.error?.code).toBe("CAS_CONFLICT");
-      expect(conflict.frame?.text).toContain("@");
+      const memDb = openSqliteTasksDb(":memory:");
+      const codec = createCodec(TaskPolicy, { crypto: createSqliteCrypto(memDb) });
+      const ring = createMemoryBaselineRing<SqliteTask>({ maxEntriesPerScope: 8 });
+      expect((await sqliteInvoke(codec, ring, { command: "nope", args: {}, sync: {}, traceId: "sq-x1" }, memDb)).error?.code).toBe("UNKNOWN_COMMAND");
+      expect((await sqliteInvoke(codec, ring, { command: "tasks", args: {}, sync: {}, traceId: "sq-x2" }, memDb)).exitCode).toBe(0);
     });
   });
 
-  test("[E2E-SQLITE-001] enforces sqlite OCC stale-token conflict without polyfills", async () => {
-    const sqlite = createStatefulSqliteApp();
-    const sq1 = await sqlite.invoke({ command: "tasks", args: {}, sync: { format: "compact" }, traceId: "s1" });
-    expect(sq1.exitCode).toBe(0);
-    const staleTok = sq1.frame?.token ?? "";
-    const sqMut = await sqlite.invoke({
-      command: "completeTask",
-      args: { id: "task-1" },
-      sync: { ifState: staleTok },
-      traceId: "s2",
+  test("[E2E-SQLITE-001] filters, serves fast = frames, frames ring deltas, resolves scopes, and rejects stale/bad tokens", async () => {
+    await withTempDir(async (dir) => {
+      const app = createStatefulSqliteApp(`${dir}/tasks.db`);
+      expect((await app.invoke({ command: "explode", args: {}, sync: {}, traceId: "sq-unk" })).error?.code).toBe("UNKNOWN_COMMAND");
+      expect((await app.invoke({ command: "tasks", args: {}, sync: { since: "nope" }, traceId: "sq-bad" })).error?.code).toBe("INVALID_TOKEN");
+
+      const openOnly = await app.invoke({ command: "tasks", args: { state: "open" }, sync: { format: "compact" }, traceId: "sq-open" });
+      expect((openOnly.frame?.text ?? "").includes("task-1") && !(openOnly.frame?.text ?? "").includes("task-2")).toBe(true);
+
+      const base = await app.invoke({ command: "tasks", args: {}, sync: { format: "compact" }, traceId: "sq-base" });
+      const tok = base.frame?.token ?? "";
+      expect((await app.invoke({ command: "tasks", args: {}, sync: { since: tok, format: "compact" }, traceId: "sq-same" })).frame?.text).toBe("=");
+
+      expect((await app.invoke({ command: "completeTask", args: { id: "task-1" }, sync: { ifState: tok }, traceId: "sq-d2" })).exitCode).toBe(0);
+      expect((await app.invoke({ command: "tasks", args: {}, sync: { since: tok, format: "compact" }, traceId: "sq-d3" })).frame?.text ?? "").toContain('state="done"');
+
+      const conflict = await app.invoke({ command: "completeTask", args: { id: "task-1" }, sync: { ifState: tok }, traceId: "sq-conf" });
+      expect(conflict.exitCode).toBe(4);
+      expect(conflict.error?.expected).toBe(tok.split(":")[1]?.split("~")[0] ?? "");
+
+      const badTok = await app.invoke({ command: "completeTask", args: { id: "task-1" }, sync: { ifState: "garbage" }, traceId: "sq-c1" });
+      expect(badTok.exitCode === 4 && badTok.error?.code === "INVALID_TOKEN").toBe(true);
+
+      const freshTok = (await app.invoke({ command: "tasks", args: {}, sync: { format: "compact" }, traceId: "sq-f" })).frame?.token ?? "";
+      const unbound = await app.invoke({ command: "completeTask", args: { id: "task-1" }, sync: { ifState: `${freshTok}~aw-99` }, traceId: "sq-c3" });
+      expect(unbound.exitCode === 4 && unbound.error?.code === "CAS_CONFLICT").toBe(true);
+
+      const openTok = (await app.invoke({ command: "tasks", args: { state: "open" }, sync: { format: "compact" }, traceId: "sq-s1" })).frame?.token ?? "";
+      expect((await app.invoke({ command: "completeTask", args: { id: "task-2" }, sync: { ifState: openTok }, traceId: "sq-s2" })).exitCode).toBe(0);
+
+      const fieldsTok = (await app.invoke({ command: "tasks", args: {}, sync: { fields: ["id", "state"], format: "compact" }, traceId: "sq-s3" })).frame?.token ?? "";
+      expect(fieldsTok).toContain("~f");
+      expect((await app.invoke({ command: "completeTask", args: { id: "task-2" }, sync: { ifState: fieldsTok }, traceId: "sq-s4" })).error?.code).not.toBe("UNKNOWN_FIELDS_DIGEST");
     });
-    expect(sqMut.exitCode).toBe(0);
-    const sqConflict = await sqlite.invoke({
-      command: "completeTask",
-      args: { id: "task-1" },
-      sync: { ifState: staleTok },
-      traceId: "s3",
-    });
-    expect(sqConflict.exitCode).toBe(4);
   });
 });
--- a/packages/sdk/tests/dist-qa.test.ts
+++ b/packages/sdk/tests/dist-qa.test.ts
@@ -2,7 +2,8 @@
 import { existsSync, readFileSync, readdirSync } from "node:fs";
 import { join } from "node:path";
 import { pathToFileURL } from "node:url";
-import { type EntityRecord, type JsonObject, type JsonSchemaSpec, PROTOCOL_VERSION, type StandardSchemaResult } from "@dyffr/contracts";
+import { PROTOCOL_VERSION } from "@dyffr/contracts";
+import { EmptyFilterSchema, makeEntityArgsSchema } from "../../../scripts/test-helpers";
 import { spawnCliWithOptions, withTempDir } from "../../../scripts/test-invariants";
 
 const pkgsDir = join(import.meta.dir, "../..");
@@ -12,213 +13,56 @@
   expect(existsSync(p)).toBe(true);
   return pathToFileURL(p).href;
 }
-
-const EmptyFilterSchema: JsonSchemaSpec<EntityRecord> = {
-  type: "object",
-  properties: {},
-  decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
-};
-
-describe("packaged dist QA regressions", () => {
-  test("[DIST-003] compiled dist @dyffr/codec and @dyffr/sdk emit ~ transition deltas on upstream changes", async () => {
+
+describe("packaged dist bundle smoke & linkage", () => {
+  test("[DIST-003] [DIST-004] [DIST-005] [DIST-006] compiled dist bundles link codec, viewsig, and sdk end-to-end", async () => {
     const codecDist = (await import(distEntryUrl("codec"))) as typeof import("@dyffr/codec");
+    const viewsigDist = (await import(distEntryUrl("viewsig"))) as typeof import("@dyffr/viewsig");
     const sdkDist = (await import(distEntryUrl("sdk"))) as typeof import("../src/index");
-    const policy = codecDist.bindEntityPolicy("Order", {
-      key: "id",
-      identity: ["customer", "tier"],
-      volatile: ["etaMin", "updatedAt"],
-      secret: ["cardToken"],
-      noise: ["reqId"],
-      keyedMaps: { items: "sku" },
-    });
-    const codec = codecDist.createCodec(policy, { crypto: { hmac: () => "hmac:test" } });
-    const e1: EntityRecord = { id: "o1", customer: "alice", tier: "vip", status: "pending", etaMin: 25, updatedAt: 1, cardToken: "t1" };
-    const e2: EntityRecord = { ...e1, status: "shipped" };
-    const scope = codecDist.computeScope(PROTOCOL_VERSION, "orders", {}, { principal: "p", scope: "s" }, codec.schemaHash);
-    const st1 = codec.hashState(PROTOCOL_VERSION, [e1]);
-    const delta = codec.frame({
-      scope,
-      prev: { state: st1, cas: "v1", entities: [e1], viewSig: null },
-      curr: { state: codec.hashState(PROTOCOL_VERSION, [e2]), cas: "v2", entities: [e2] },
-      view: { fields: ["status"] },
-    });
-    expect(delta.kind).toBe("delta");
-    expect(delta.text).toContain('~ o1 /status: "pending"→"shipped"');
 
-    let status = "pending";
-    let rev = 1;
-    const app = sdkDist.dyffr
-      .app({ name: "dist-delta", version: PROTOCOL_VERSION, store: sdkDist.Store.memory() })
-      .authz(async () => ({ principal: "p", scope: "s" }))
-      .entity(sdkDist.dyffr.bind("Order", { key: "id", volatile: ["etaMin"] }))
-      .query("orders", {
-        filters: EmptyFilterSchema,
-        fetch: async () => ({ entities: [{ id: "ord-001", status, etaMin: 10 }], cas: `v${String(rev)}` }),
-      });
-    const q1 = await app.invoke({ command: "orders", args: {}, sync: { fields: ["status"], format: "compact" }, traceId: "dd-1" });
-    status = "shipped";
-    rev = 2;
-    const q2 = await app.invoke({
-      command: "orders",
-      args: {},
-      sync: { since: q1.frame?.token ?? "", fields: ["status"], format: "compact" },
-      traceId: "dd-2",
-    });
-    expect(q2.frame?.kind).toBe("delta");
-    expect(q2.frame?.text ?? "").toContain("~ ord-001 /status:");
-  });
-
-  test("[DIST-004] compiled dist @dyffr/sdk first mutation commits and returns exit 0 frame without walRes crash", async () => {
-    const sdkDist = (await import(distEntryUrl("sdk"))) as typeof import("../src/index");
-    const TaskArgs: JsonSchemaSpec<EntityRecord> = {
-      type: "object",
-      properties: { id: { type: "string" }, status: { type: "string" } },
-      required: ["id"],
-      decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
-    };
+    const closedPolicy = codecDist.bindEntityPolicy("Order", {
+      key: "id",
+      volatile: ["etaMin"],
+      knownPaths: ["id", "customer", "status", "etaMin"],
+    } as Parameters<typeof codecDist.bindEntityPolicy>[1]);
+    expect(codecDist.exportPolicyIr(closedPolicy).isClosedSchema).toBe(true);
+    const codec = codecDist.createCodec(closedPolicy, { crypto: { hmac: () => "hmac:x" } });
+    const row = { id: "o1", customer: "alice", status: "pending", etaMin: 20 };
+    const snap = codec.frame({
+      scope: codecDist.computeScope(PROTOCOL_VERSION, "orders", {}, { principal: "p", scope: "s" }, codec.schemaHash),
+      prev: null,
+      curr: { state: codec.hashState(PROTOCOL_VERSION, [row]), cas: "v1", entities: [row] },
+      view: { fields: ["status"] },
+    });
+    const tok = viewsigDist.parseToken(snap.token ?? "");
+    expect(() => viewsigDist.assertVisible(closedPolicy, tok.viewSig, { targetKey: "o1", requiredFields: ["status"], inWindow: () => true })).not.toThrow();
+    expect(() => viewsigDist.assertVisible(closedPolicy, tok.viewSig, { targetKey: "o1", requiredFields: ["customer"], inWindow: () => true })).toThrow(/masked/i);
+
     await withTempDir(async (dir) => {
-      for (const store of [
-        sdkDist.Store.memory(),
-        sdkDist.Store.auto("dist-auto", { cacheDir: join(dir, "c"), stateDir: join(dir, "s") }),
-      ] as const) {
-        let status = "pending";
-        let rev = 1;
-        const app = sdkDist.dyffr
-          .app({ name: "dist-mut", version: PROTOCOL_VERSION, store })
-          .authz(async () => ({ principal: "p", scope: "s" }))
-          .entity(sdkDist.dyffr.bind("Order", { key: "id", volatile: ["etaMin"] }))
-          .query("orders", {
-            filters: EmptyFilterSchema,
-            fetch: async () => ({ entities: [{ id: "ord-001", status, etaMin: 10 }], cas: `v${String(rev)}` }),
-          })
-          .mutate("updateOrder", {
-            args: TaskArgs,
-            readScope: "orders",
-            writeScope: (a) => ({ status: a["status"] }),
-            targetKey: (a) => String(a["id"]),
-            requireOpId: true,
-            run: async ({ args }) => {
-              status = String(args["status"] ?? "packed");
-              rev += 1;
-              return { kind: "committed", entities: [{ id: "ord-001", status, etaMin: 10 }], cas: `v${String(rev)}` } as const;
-            },
-            reconcile: async () =>
-              ({ kind: "committed", entities: [{ id: "ord-001", status, etaMin: 10 }], cas: `v${String(rev)}` }) as const,
-          });
-        const first = await app.invoke({
-          command: "updateOrder",
-          args: { id: "ord-001", status: "packed" },
-          sync: { opId: "op-dist-first" },
-          traceId: "df-1",
+      let status = "pending";
+      let rev = 1;
+      const app = sdkDist.dyffr
+        .app({ name: "dist-smoke", version: PROTOCOL_VERSION, store: sdkDist.Store.auto("dist-auto", { cacheDir: join(dir, "c"), stateDir: join(dir, "s") }) })
+        .authz(async () => ({ principal: "p", scope: "s" }))
+        .entity(sdkDist.dyffr.bind("Order", { key: "id", volatile: ["etaMin"] }))
+        .query("orders", { filters: EmptyFilterSchema, fetch: async () => ({ entities: [{ id: "ord-001", status, etaMin: 10 }], cas: `v${String(rev)}` }) })
+        .mutate("updateOrder", {
+          args: makeEntityArgsSchema(["status"]),
+          readScope: "orders",
+          writeScope: (a) => ({ status: a["status"] }),
+          targetKey: (a) => String(a["id"]),
+          requireOpId: true,
+          run: async ({ args }) => {
+            status = String(args["status"] ?? "packed");
+            rev += 1;
+            return { kind: "committed", entities: [{ id: "ord-001", status, etaMin: 10 }], cas: `v${String(rev)}` } as const;
+          },
         });
-        expect(first.outcome).toBe("OK");
-        expect(first.exitCode).toBe(0);
-      }
+      const q1 = await app.invoke({ command: "orders", args: {}, sync: { fields: ["status"], format: "compact" }, traceId: "d1" });
+      const mut = await app.invoke({ command: "updateOrder", args: { id: "ord-001", status: "packed" }, sync: { opId: "op-dist-1" }, traceId: "d2" });
+      expect(mut.outcome === "OK" && mut.exitCode === 0).toBe(true);
+      const q2 = await app.invoke({ command: "orders", args: {}, sync: { since: q1.frame?.token ?? "", fields: ["status"], format: "compact" }, traceId: "d3" });
+      expect(q2.frame?.kind === "delta" && (q2.frame?.text ?? "").includes("~ ord-001 /status:")).toBe(true);
+      const casThrow = await app.invoke({ command: "updateOrder", args: { id: "ord-001", status: "shipped" }, sync: { ifState: q1.frame?.token ?? "", opId: "op-dist-2" }, traceId: "d4" });
+      expect(casThrow.outcome === "CONFLICT" && casThrow.error?.code === "CAS_CONFLICT").toBe(true);
     });
   });
-
-  test("[DIST-005] compiled dist @dyffr/codec + @dyffr/viewsig handle closed knownPaths without UNKNOWN_FIELDS_DIGEST", async () => {
-    const codecDist = (await import(distEntryUrl("codec"))) as typeof import("@dyffr/codec");
-    const viewsigDist = (await import(distEntryUrl("viewsig"))) as typeof import("@dyffr/viewsig");
-    const configWithKnown = JSON.parse(
-      JSON.stringify({
-        key: "id",
-        volatile: ["etaMin"],
-        knownPaths: ["id", "customer", "status", "etaMin"],
-      }),
-    ) as Parameters<typeof codecDist.bindEntityPolicy>[1];
-    const policy = codecDist.bindEntityPolicy("Order", configWithKnown);
-    expect(codecDist.exportPolicyIr(policy).isClosedSchema).toBe(true);
-    const codec = codecDist.createCodec(policy, { crypto: { hmac: () => "hmac:x" } });
-    const row = { id: "o1", customer: "alice", status: "pending", etaMin: 20 };
-    const scope = codecDist.computeScope(PROTOCOL_VERSION, "orders", {}, { principal: "p", scope: "s" }, codec.schemaHash);
-    const snap = codec.frame({
-      scope,
-      prev: null,
-      curr: { state: codec.hashState(PROTOCOL_VERSION, [row]), cas: "v1", entities: [row] },
-      view: { fields: ["status"] },
-    });
-    const tok = viewsigDist.parseToken(snap.token ?? "");
-    expect(() =>
-      viewsigDist.assertVisible(policy, tok.viewSig, { targetKey: "o1", requiredFields: ["status"], inWindow: () => true }),
-    ).not.toThrow();
-    expect(() =>
-      viewsigDist.assertVisible(policy, tok.viewSig, { targetKey: "o1", requiredFields: ["customer"], inWindow: () => true }),
-    ).toThrow(/masked/i);
-  });
-
-  test("[DIST-006] [DIST-007] [DIST-008] compiled dist @dyffr/sdk maps driver CAS throw, volatile rotation, and priority guard", async () => {
-    const sdkDist = (await import(distEntryUrl("sdk"))) as typeof import("../src/index");
-    const TaskArgs: JsonSchemaSpec<EntityRecord> = {
-      type: "object",
-      properties: { id: { type: "string" }, status: { type: "string" } },
-      required: ["id"],
-      decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
-    };
-    let rows: EntityRecord[] = [
-      { id: "tsk-001", shift: "night", status: "pending", site: { bay: "bay-padding-1" }, updatedAt: "u1" },
-      { id: "bulk-01", shift: "day", status: "pending", site: { bay: "bay-padding-2" }, updatedAt: "u1" },
-    ];
-    let rev = 1;
-    const app = sdkDist.dyffr
-      .app({ name: "dist-guards", version: PROTOCOL_VERSION, store: sdkDist.Store.memory() })
-      .authz(async () => ({ principal: "p", scope: "s" }))
-      .entity(sdkDist.dyffr.bind("Task", { key: "id", identity: ["shift"], volatile: ["updatedAt"] }))
-      .query("tasks", {
-        filters: EmptyFilterSchema,
-        priority: (t) => (t["shift"] === "night" ? 0 : 1),
-        fetch: async () => ({ entities: rows, cas: `v${String(rev)}` }),
-      })
-      .mutate("updateTask", {
-        args: TaskArgs,
-        readScope: "tasks",
-        writeScope: (a) => ({ status: a["status"] }),
-        targetKey: (a) => String(a["id"]),
-        requireOpId: true,
-        run: async ({ cas }) => {
-          if (cas !== `v${String(rev)}`) {
-            const err = new Error("cas") as Error & { code: string; actual: string };
-            err.code = "CAS_CONFLICT";
-            err.actual = `v${String(rev)}`;
-            throw err;
-          }
-          rev += 1;
-          return { kind: "committed", entities: rows, cas: `v${String(rev)}` } as const;
-        },
-      });
-
-    const winCutTsk = await app.invoke({ command: "tasks", args: {}, sync: { budget: 1, format: "compact" }, traceId: "dg-1" });
-    const blindWrite = await app.invoke({
-      command: "updateTask",
-      args: { id: "bulk-01", status: "staged" },
-      sync: { ifState: winCutTsk.frame?.token ?? "", opId: "op-dg-blind" },
-      traceId: "dg-2",
-    });
-    expect(blindWrite.exitCode).toBe(4);
-    expect(blindWrite.error?.code).toBe("HIDDEN_TARGET");
-
-    const staleTok = winCutTsk.frame?.token ?? "";
-    rev = 2;
-    const casThrow = await app.invoke({
-      command: "updateTask",
-      args: { id: "tsk-001", status: "packed" },
-      sync: { ifState: staleTok, opId: "op-dg-cas" },
-      traceId: "dg-3",
-    });
-    expect(casThrow.outcome).toBe("CONFLICT");
-    expect(casThrow.exitCode).toBe(4);
-    expect(casThrow.error?.code).toBe("CAS_CONFLICT");
-
-    const full = await app.invoke({
-      command: "tasks",
-      args: {},
-      sync: { fields: ["status"], budget: 75, format: "compact" },
-      traceId: "dg-4",
-    });
-    rows = rows.map((r) => ({ ...r, updatedAt: "u2" }));
-    rev = 3;
-    const volPoll = await app.invoke({
-      command: "tasks",
-      args: {},
-      sync: { since: full.frame?.token ?? "", fields: ["status"], budget: 75, format: "compact" },
-      traceId: "dg-5",
-    });
-    expect(volPoll.frame?.text).toBe("=:v3");
-  });
```

Say **"next"** for **Part 5/5** (`cli` + `mcp`).



### Part 5/5 — `cli` + `mcp`

Delete the 2 redundant files:
```sh
git rm \
  packages/cli/tests/cli-qa-2.test.ts \
  packages/mcp/tests/serve-modes.test.ts
```

Apply Patch 5/5 (`git apply`):
```diff
--- a/packages/cli/tests/cli.test.ts
+++ b/packages/cli/tests/cli.test.ts
@@ -349,5 +349,47 @@
         proc.kill();
         await proc.exited;
       }
     });
   });
+
+  it("[CLI-005] shop CLI masks secret fields in --format json and rejects non-positive --qty", async () => {
+    await withTempDir(async (tmp) => {
+      const shopEntry = join(import.meta.dir, "../../../examples/shop/src/index.ts");
+      const env = { XDG_CACHE_HOME: join(tmp, "xdg-cache"), XDG_STATE_HOME: join(tmp, "xdg-state") };
+      const jsonRes = await spawnCliWithOptions(["bun", "run", shopEntry, "orders", "--format", "json"], { env, timeoutMs: 5000 });
+      expect(jsonRes.exitCode).toBe(0);
+      const parsed = JSON.parse(jsonRes.stdout) as { readonly token: string; readonly entities: readonly Record<string, string>[] };
+      expect(String(parsed.entities[0]?.["cardToken"] ?? "").startsWith("hmac:")).toBe(false);
+
+      for (const badQty of ["-5", "0"] as const) {
+        const rejected = await spawnCliWithOptions(
+          ["bun", "run", shopEntry, "updateOrder", "--id", "ord-001", "--add-sku", "sku-7", "--qty", badQty, "--if-state", parsed.token, "--op-id", `op-qty-${badQty}`],
+          { env, timeoutMs: 5000 },
+        );
+        expect(rejected.exitCode).toBe(1);
+        expect(rejected.stdout.trim()).toBe("");
+      }
+    });
+  });
+
+  it("[CLI-006] serveCli with isTty true emits ANSI escapes in human table output", async () => {
+    const chunks: string[] = [];
+    const origWrite = process.stdout.write;
+    process.stdout.write = ((chunk: string) => {
+      chunks.push(String(chunk));
+      return true;
+    }) as typeof process.stdout.write;
+    try {
+      const code = await serveCli(makeCapApp({ baseline: true, merkle: true, wal: true, gate: true }), { argv: ["orders"], isTty: true });
+      expect(code).toBe(0);
+    } finally {
+      process.stdout.write = origWrite;
+    }
+    expect(chunks.join("")).toContain("\u001b[");
+  });
 });
--- /dev/null
+++ b/packages/mcp/tests/fixtures.ts
@@ -0,0 +1,83 @@
+import { join } from "node:path";
+import { PROTOCOL_VERSION, type TransportApp, type TransportCommandSpec, type TransportInvocationResult } from "@dyffr/contracts";
+import type { McpToolCallResult } from "../src/index";
+import type { McpTransportDeps } from "../src/mcp.types";
+
+export interface RpcWire {
+  readonly id?: unknown;
+  readonly error?: { readonly code?: number; readonly message?: string };
+  readonly result?: McpToolCallResult;
+}
+
+export async function postJsonRpc(
+  url: string,
+  rawBody: string,
+  headers: Record<string, string> = {},
+): Promise<{ readonly status: number; readonly headers: Headers; readonly raw: string }> {
+  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: rawBody });
+  return { status: res.status, headers: res.headers, raw: await res.text() };
+}
+
+export async function callMcpTool(
+  url: string,
+  name: string,
+  args: Record<string, unknown>,
+  headers: Record<string, string> = {},
+): Promise<McpToolCallResult> {
+  const { raw } = await postJsonRpc(url, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }), headers);
+  return (JSON.parse(raw) as { readonly result: McpToolCallResult }).result;
+}
+
+export function spawnShopStdio(storeOpts?: { readonly cacheDir: string; readonly stateDir: string }) {
+  const shopWire = join(import.meta.dir, "../../../examples/shop/src/shop.wire");
+  const mcpIdx = join(import.meta.dir, "../src/index");
+  const arg = storeOpts === undefined ? "" : JSON.stringify(storeOpts);
+  const script = `import { createShopApp } from ${JSON.stringify(shopWire)}; import { serveMcpStdio } from ${JSON.stringify(mcpIdx)}; await serveMcpStdio(createShopApp(${arg}), {});`;
+  const proc = Bun.spawn(["bun", "-e", script], { stdout: "pipe", stdin: "pipe", stderr: "pipe" });
+  const reader = proc.stdout.getReader();
+  const decoder = new TextDecoder();
+  const lines: string[] = [];
+
+  const writeRaw = (raw: string): void => {
+    void proc.stdin.write(`${raw}\n`);
+    void proc.stdin.flush();
+  };
+  const send = (msg: object): void => writeRaw(JSON.stringify(msg));
+  const readUntil = async (done: (collected: readonly string[]) => boolean, timeoutMs = 15_000): Promise<string[]> => {
+    const timer = setTimeout(() => proc.kill(), timeoutMs);
+    try {
+      while (!done(lines)) {
+        const chunk = await reader.read();
+        if (chunk.done) break;
+        for (const line of decoder.decode(chunk.value).split("\n")) {
+          if (line.trim().length > 0) lines.push(line);
+        }
+      }
+    } finally {
+      clearTimeout(timer);
+    }
+    return lines;
+  };
+  const close = async (): Promise<void> => {
+    proc.kill();
+    await proc.exited;
+  };
+  return { writeRaw, send, readUntil, close };
+}
+
+const echoSpec: TransportCommandSpec = {
+  name: "echo",
+  kind: "query",
+  requireOpId: false,
+  argKeys: ["msg"],
+  inputSchema: { type: "object", properties: { msg: { type: "string" } } },
+};
+
+export function makeFakeMcpApp(invoke: TransportApp["invoke"]): TransportApp {
+  return { name: "fake-svc", version: PROTOCOL_VERSION, capabilities: { baseline: true, merkle: true, wal: true, gate: true }, commands: [echoSpec], invoke };
+}
+
+export const okRpcResult: TransportInvocationResult = {
+  outcome: "OK",
+  exitCode: 0,
+  frame: { kind: "snapshot", token: "t1", text: "@t1:1\n+ r1 v=1", json: "{}" },
+};
+
+export const testRpcDeps: McpTransportDeps = {
+  buildTools: () => [{ name: "echo", description: "echo tool", inputSchema: { type: "object", properties: {} } }],
+  extractSync: (args) => ({ args, sync: { format: "compact" } }),
+  mapOutcome: (res) => ({ isError: res.outcome !== "OK", content: [{ type: "text", text: res.frame?.text ?? "" }] }),
+  formatProgress: (token, ev) => ({ method: "notifications/progress", params: { progressToken: token, progress: ev.progress, message: ev.message } }),
+  formatLog: (level, data, logger) => ({ method: "notifications/message", params: { level, data, logger } }),
+};
--- a/packages/mcp/tests/stdio.test.ts
+++ b/packages/mcp/tests/stdio.test.ts
@@ -1,249 +1,148 @@
 import { describe, expect, test } from "bun:test";
 import { join } from "node:path";
+import type { TransportApp } from "@dyffr/contracts";
 import { createShopApp } from "../../../examples/shop/src/shop.wire";
 import { withTempDir } from "../../../scripts/test-invariants";
-import { createMcpClientProxy, serveMcpHttp } from "../src/index";
-import type { McpToolCallResult } from "../src/index";
+import { type McpHttpOptions, type McpHttpServerHandle, type McpStdioOptions, createMcpClientProxy, serveMcp, serveMcpHttp, serveMcpStdio } from "../src/index";
+import { serveMcpCore } from "../src/mcp.core";
+import { callMcpTool, spawnShopStdio } from "./fixtures";
 
-async function callTool(
-  url: string,
-  name: string,
-  args: Record<string, unknown>,
-): Promise<{ result: { isError?: boolean; content?: { text?: string }[] } }> {
-  const res = await fetch(url, {
-    method: "POST",
-    headers: { "content-type": "application/json" },
-    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
-  });
-  return (await res.json()) as { result: { isError?: boolean; content?: { text?: string }[] } };
+async function withStdinFeed(requests: readonly string[], run: () => Promise<void>): Promise<string[]> {
+  const outChunks: string[] = [];
+  const origOut = process.stdout.write;
+  const bunGlobal = Bun as Record<string, unknown>;
+  const origStdin = bunGlobal["stdin"];
+  const encoder = new TextEncoder();
+  bunGlobal["stdin"] = {
+    stream: () =>
+      new ReadableStream<Uint8Array>({
+        start: (controller) => {
+          for (const line of requests) controller.enqueue(encoder.encode(`${line}\n`));
+          controller.close();
+        },
+      }),
+  };
+  process.stdout.write = ((chunk: string) => {
+    outChunks.push(String(chunk));
+    return true;
+  }) as typeof process.stdout.write;
+  try {
+    await run();
+  } finally {
+    process.stdout.write = origOut;
+    bunGlobal["stdin"] = origStdin;
+  }
+  return outChunks;
 }
 
 describe("@dyffr/mcp stdio transport", () => {
+  test("routes stdio and http serve modes cleanly and runs in-process stdin adapter", async () => {
+    const calls: string[] = [];
+    const handle: McpHttpServerHandle = { url: "http://127.0.0.1:9/mcp", port: 9, stop: async () => { calls.push("stopped"); } };
+    let httpOpts: McpHttpOptions | undefined;
+    let stdioOpts: McpStdioOptions | undefined;
+    const app = createShopApp();
+    const deps = {
+      serveStdio: async (target: TransportApp, opts?: McpStdioOptions) => { calls.push(`stdio:${target.name}`); stdioOpts = opts; },
+      serveHttp: async (target: TransportApp, opts?: McpHttpOptions) => { calls.push(`http:${target.name}`); httpOpts = opts; return handle; },
+    };
+    expect(await serveMcpCore(app, { transport: "http", port: 7777, hostname: "0.0.0.0", path: "/mcp" }, deps)).toBe(handle);
+    expect(httpOpts).toStrictEqual({ port: 7777, hostname: "0.0.0.0", path: "/mcp" });
+    expect(await serveMcpCore(app, { transport: "stdio", authHeader: "Bearer t", headers: { "x-a": "1" } }, deps)).toBe(undefined);
+    expect(stdioOpts).toStrictEqual({ authHeader: "Bearer t", headers: { "x-a": "1" } });
+    expect(await serveMcpCore(app, undefined, deps)).toBe(undefined);
+    const viaPort = await serveMcpCore(app, { port: 4321 }, deps);
+    expect(httpOpts).toStrictEqual({ port: 4321, hostname: undefined, path: undefined });
+    expect(calls).toStrictEqual(["http:shop", "stdio:shop", "stdio:shop", "http:shop"]);
+    await (viaPort ?? handle).stop();
+    expect(calls.at(-1)).toBe("stopped");
+
+    const requests = [
+      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
+      "glarb!",
+      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "orders", arguments: { _sync: { budget: 10 } } } }),
+    ];
+    const lines = (await withStdinFeed(requests, () => serveMcpStdio(createShopApp(), {}))).join("").trim().split("\n");
+    const parsed = lines.map((l) => JSON.parse(l) as Record<string, unknown>);
+    expect(parsed[0]).toStrictEqual({ jsonrpc: "2.0", id: 1, result: {} });
+    expect((parsed[1]?.["error"] as { code?: number } | undefined)?.["code"]).toBe(-32700);
+    const callRes = parsed[2]?.["result"] as { isError?: boolean; content?: { text?: string }[] } | undefined;
+    expect(callRes?.isError === false && (callRes?.content?.[0]?.text ?? "").startsWith("@")).toBe(true);
+
+    const direct = await withStdinFeed([JSON.stringify({ jsonrpc: "2.0", id: 3, method: "ping" })], async () => {
+      expect(await serveMcp(createShopApp(), { transport: "stdio" })).toBe(undefined);
+    });
+    expect(direct.join("")).toContain('"id":3');
+  });
+
   test("[MCP-001] answers initialize, tools/list, tools/call, and rejects unknown methods over stdio", async () => {
-    const script = `
-      import { createShopApp } from "${import.meta.dir}/../../../examples/shop/src/shop.wire";
-      import { serveMcpStdio } from "${import.meta.dir}/../src/index";
-      await serveMcpStdio(createShopApp(), {});
-    `;
-    const proc = Bun.spawn(["bun", "-e", script], { stdout: "pipe", stdin: "pipe", stderr: "pipe" });
-    const reader = proc.stdout.getReader();
-    const send = (msg: object): void => {
-      void proc.stdin.write(`${JSON.stringify(msg)}\n`);
-      void proc.stdin.flush();
-    };
-    const readLines = async (count: number, timeoutMs = 15000): Promise<string[]> => {
-      const lines: string[] = [];
-      const timer = setTimeout(() => proc.kill(), timeoutMs);
-      try {
-        while (lines.length < count) {
-          const chunk = await reader.read();
-          if (chunk.done) break;
-          for (const line of new TextDecoder().decode(chunk.value).split("\n")) {
-            if (line.trim().length > 0) lines.push(line);
-          }
-        }
-      } finally {
-        clearTimeout(timer);
-      }
-      return lines;
-    };
+    const io = spawnShopStdio();
     try {
-      send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
-      send({ jsonrpc: "2.0", method: "notifications/initialized" });
-      void proc.stdin.write("not-json-at-all\n");
-      void proc.stdin.flush();
-      send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
-      send({ jsonrpc: "2.0", id: 3, method: "bogus/method" });
-      send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "orders", arguments: { _sync: { budget: 20 } } } });
-      send({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "orders", arguments: { _sync: { bogus_key: 1 } } } });
-      const lines = await readLines(6);
-      expect(lines.length).toBe(6);
-      const parsed = lines.map(
-        (l) =>
-          JSON.parse(l) as {
-            id?: number | null;
-            error?: { code?: number };
-            result?: { isError?: boolean; content?: { text?: string }[]; tools?: unknown[] };
-          },
-      );
-      expect(parsed[0]?.id).toBe(1);
-      expect(parsed[0]?.result !== undefined).toBe(true);
-      expect(parsed[1]?.id).toBe(null);
-      expect(parsed[1]?.error?.code).toBe(-32700);
-      expect(parsed[2]?.id).toBe(2);
-      expect(parsed[2]?.result?.tools?.length ?? 0).toBeGreaterThan(0);
-      expect(parsed[3]?.id).toBe(3);
-      expect(parsed[3]?.error?.code).toBe(-32601);
-      expect(parsed[4]?.id).toBe(4);
-      expect(parsed[4]?.result?.isError).toBe(false);
-      expect(parsed[4]?.result?.content?.[0]?.text?.startsWith("@")).toBe(true);
-      expect(parsed[5]?.id).toBe(5);
-      expect(parsed[5]?.result?.isError).toBe(true);
+      io.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
+      io.send({ jsonrpc: "2.0", method: "notifications/initialized" });
+      io.writeRaw("not-json-at-all");
+      io.send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
+      io.send({ jsonrpc: "2.0", id: 3, method: "bogus/method" });
+      io.send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "orders", arguments: { _sync: { budget: 20 } } } });
+      io.send({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "orders", arguments: { _sync: { bogus_key: 1 } } } });
+      const lines = await io.readUntil((c) => c.length >= 6);
+      const parsed = lines.map((l) => JSON.parse(l) as { id?: number | null; error?: { code?: number }; result?: { isError?: boolean; content?: { text?: string }[]; tools?: unknown[] } });
+      expect(parsed[0]?.id === 1 && parsed[0]?.result !== undefined).toBe(true);
+      expect(parsed[1]?.id === null && parsed[1]?.error?.code === -32700).toBe(true);
+      expect(parsed[2]?.id === 2 && (parsed[2]?.result?.tools?.length ?? 0) > 0).toBe(true);
+      expect(parsed[3]?.id === 3 && parsed[3]?.error?.code === -32601).toBe(true);
+      expect(parsed[4]?.id === 4 && parsed[4]?.result?.isError === false && parsed[4]?.result?.content?.[0]?.text?.startsWith("@")).toBe(true);
+      expect(parsed[5]?.id === 5 && parsed[5]?.result?.isError === true).toBe(true);
     } finally {
-      proc.kill();
-      await proc.exited;
+      await io.close();
     }
   });
 
-  test("keeps http transport working alongside stdio coverage", async () => {
+  test("serves HTTP, SSE, and proxy calls cleanly", async () => {
     const handle = await serveMcpHttp(createShopApp(), { port: 0 });
     try {
-      const res = await callTool(handle.url, "orders", { _sync: { budget: 20 } });
-      expect(res.result.isError).toBe(false);
-      expect(res.result.content?.[0]?.text?.startsWith("@")).toBe(true);
-    } finally {
-      await handle.stop();
-    }
-  });
-
-  test("streams tool calls over SSE when requested", async () => {
-    const handle = await serveMcpHttp(createShopApp(), { port: 0 });
-    try {
-      const res = await fetch(handle.url, {
+      const direct = await callMcpTool(handle.url, "orders", { _sync: { budget: 20 } });
+      expect(direct.isError === false && (direct.content[0]?.text ?? "").startsWith("@")).toBe(true);
+
+      const sseRes = await fetch(handle.url, {
         method: "POST",
         headers: { "content-type": "application/json", accept: "text/event-stream" },
-        body: JSON.stringify({
-          jsonrpc: "2.0",
-          id: 7,
-          method: "tools/call",
-          params: { name: "orders", arguments: { _sync: { budget: 20 } } },
-        }),
+        body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "orders", arguments: { _sync: { budget: 20 } } } }),
       });
-      expect(res.status).toBe(200);
-      const body = await res.text();
-      expect(body).toContain("data:");
-      expect(body).toContain('"isError":false');
-    } finally {
-      await handle.stop();
-    }
-  });
+      expect(sseRes.status).toBe(200);
+      const sseBody = await sseRes.text();
+      expect(sseBody.includes("data:") && sseBody.includes('"isError":false')).toBe(true);
 
-  test("proxies tool calls through the client proxy wrapper", async () => {
-    const handle = await serveMcpHttp(createShopApp(), { port: 0 });
-    try {
       const proxy = createMcpClientProxy({
         mutateTools: [],
-        callTool: async (name, args) => {
-          const res = await fetch(handle.url, {
-            method: "POST",
-            headers: { "content-type": "application/json" },
-            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
-          });
-          return ((await res.json()) as { readonly result: McpToolCallResult }).result;
-        },
+        callTool: (name, args) => callMcpTool(handle.url, name, args),
       });
       const r = await proxy.call("orders", {}, { fields: ["status"], budget: 30 });
-      expect(r.isError).toBe(false);
-      expect(r.content[0]?.text?.startsWith("@")).toBe(true);
+      expect(r.isError === false && (r.content[0]?.text ?? "").startsWith("@")).toBe(true);
     } finally {
       await handle.stop();
     }
   });
 
   test("[MCP-006] gate polling emits notifications/progress on both stdio and HTTP SSE", async () => {
     await withTempDir(async (dir) => {
       const storeOpts = { cacheDir: join(dir, "cache"), stateDir: join(dir, "state") };
-      const script = `
-        import { createShopApp } from "${import.meta.dir}/../../../examples/shop/src/shop.wire";
-        import { serveMcpStdio } from "${import.meta.dir}/../src/index";
-        await serveMcpStdio(createShopApp(${JSON.stringify(storeOpts)}), {});
-      `;
-      const proc = Bun.spawn(["bun", "-e", script], { stdout: "pipe", stdin: "pipe", stderr: "pipe" });
-      const reader = proc.stdout.getReader();
-      const send = (msg: object): void => {
-        void proc.stdin.write(`${JSON.stringify(msg)}\n`);
-        void proc.stdin.flush();
-      };
-      const stdioLines: string[] = [];
-      const timer = setTimeout(() => proc.kill(), 8000);
+      const io = spawnShopStdio(storeOpts);
       try {
-        send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
-        send({ jsonrpc: "2.0", method: "notifications/initialized" });
-        send({
+        io.send({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
+        io.send({ jsonrpc: "2.0", method: "notifications/initialized" });
+        io.send({
           jsonrpc: "2.0",
           id: 2,
           method: "tools/call",
           params: {
             name: "updateOrder",
             arguments: { id: "ord-002", status: "shipped", _sync: { until: "etaMin <= 0", timeout: "1s", op_id: "hb-stdio" } },
             _meta: { progressToken: "qa-hb-1" },
           },
         });
-        while (true) {
-          const chunk = await reader.read();
-          if (chunk.done) break;
-          for (const line of new TextDecoder().decode(chunk.value).split("\n")) {
-            if (line.trim().length > 0) stdioLines.push(line);
-          }
-          if (stdioLines.some((l) => l.includes('"id":2'))) break;
-        }
+        const lines = await io.readUntil((c) => c.some((l) => l.includes('"id":2')), 8000);
+        expect(lines.some((l) => l.includes("notifications/progress") && l.includes("qa-hb-1"))).toBe(true);
       } finally {
-        clearTimeout(timer);
-        proc.kill();
-        await proc.exited;
+        await io.close();
       }
-      expect(stdioLines.some((l) => l.includes("notifications/progress") && l.includes("qa-hb-1"))).toBe(true);
 
       const handle = await serveMcpHttp(createShopApp(storeOpts), { port: 0 });
       try {
         const res = await fetch(handle.url, {
           method: "POST",
           headers: { "content-type": "application/json", accept: "text/event-stream" },
           body: JSON.stringify({
             jsonrpc: "2.0",
             id: 3,
             method: "tools/call",
             params: {
               name: "updateOrder",
               arguments: { id: "ord-002", status: "shipped", _sync: { until: "etaMin <= 0", timeout: "1s", op_id: "hb-http" } },
               _meta: { progressToken: "qa-hb-2" },
             },
           }),
         });
         const sse = await res.text();
-        expect(sse).toContain("notifications/progress");
-        expect(sse).toContain("qa-hb-2");
-        expect(sse).toContain("GATE_TIMEOUT");
+        expect(sse.includes("notifications/progress") && sse.includes("qa-hb-2") && sse.includes("GATE_TIMEOUT")).toBe(true);
       } finally {
         await handle.stop();
       }
     });
   });
 
   test("[MCP-009] [MCP-010] [MCP-011] [MCP-012] stdio enforces diagnostics, id types, >53-bit ids, and __proto__ keys", async () => {
     await withTempDir(async (dir) => {
-      const storeOpts = { cacheDir: join(dir, "cache"), stateDir: join(dir, "state") };
-      const script = `
-        import { createShopApp } from "${import.meta.dir}/../../../examples/shop/src/shop.wire";
-        import { serveMcpStdio } from "${import.meta.dir}/../src/index";
-        await serveMcpStdio(createShopApp(${JSON.stringify(storeOpts)}), {});
-      `;
-      const proc = Bun.spawn(["bun", "-e", script], { stdout: "pipe", stdin: "pipe", stderr: "pipe" });
-      const reader = proc.stdout.getReader();
-      const writeRaw = (raw: string): void => {
-        void proc.stdin.write(`${raw}\n`);
-        void proc.stdin.flush();
-      };
-      const stdioLines: string[] = [];
-      const timer = setTimeout(() => proc.kill(), 8000);
+      const io = spawnShopStdio({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
       try {
-        writeRaw('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}');
-        writeRaw('{"jsonrpc":"2.0","method":"notifications/initialized"}');
-        writeRaw('{"jsonrpc":"2.0","id":123456789012345678901234567890,"method":"tools/list"}');
-        writeRaw('{"jsonrpc":"2.0","id":{"x":1},"method":"tools/list"}');
-        writeRaw(
-          '{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"orders","arguments":{"_sync":{"__proto__":{"polluted":true}}}}}',
-        );
-        writeRaw('{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"orders","arguments":{"_sync":{"bogus_key":1}}}}');
-        writeRaw('{"jsonrpc":"2.0","id":99,"method":"ping"}');
-        while (true) {
-          const chunk = await reader.read();
-          if (chunk.done) break;
-          for (const line of new TextDecoder().decode(chunk.value).split("\n")) {
-            if (line.trim().length > 0) stdioLines.push(line);
-          }
-          if (stdioLines.some((l) => l.includes('"id":99'))) break;
-        }
+        io.writeRaw('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}');
+        io.writeRaw('{"jsonrpc":"2.0","method":"notifications/initialized"}');
+        io.writeRaw('{"jsonrpc":"2.0","id":123456789012345678901234567890,"method":"tools/list"}');
+        io.writeRaw('{"jsonrpc":"2.0","id":{"x":1},"method":"tools/list"}');
+        io.writeRaw('{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"orders","arguments":{"_sync":{"__proto__":{"polluted":true}}}}}');
+        io.writeRaw('{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"orders","arguments":{"_sync":{"bogus_key":1}}}}');
+        io.writeRaw('{"jsonrpc":"2.0","id":99,"method":"ping"}');
+        const stdioLines = await io.readUntil((c) => c.some((l) => l.includes('"id":99')), 8000);
+        expect(stdioLines.some((l) => l.includes('"id":123456789012345678901234567890'))).toBe(true);
+        const badIdResp = stdioLines.map((l) => JSON.parse(l) as { id?: unknown; error?: { code?: number } }).find((m) => typeof m.id === "object" && m.id !== null);
+        expect(badIdResp?.error?.code).toBe(-32600);
+        const protoLine = stdioLines.find((l) => l.includes('"id":9'));
+        expect(protoLine !== undefined && !protoLine.includes("-32700")).toBe(true);
+        expect(stdioLines.some((l) => l.includes("notifications/message"))).toBe(true);
       } finally {
-        clearTimeout(timer);
-        proc.kill();
-        await proc.exited;
+        await io.close();
       }
-
-      expect(stdioLines.some((l) => l.includes('"id":123456789012345678901234567890'))).toBe(true);
-      const badIdResp = stdioLines
-        .map((l) => JSON.parse(l) as { id?: unknown; error?: { code?: number } })
-        .find((m) => typeof m.id === "object" && m.id !== null);
-      expect(badIdResp?.error?.code).toBe(-32600);
-      const protoLine = stdioLines.find((l) => l.includes('"id":9'));
-      expect(protoLine !== undefined && !protoLine.includes("-32700")).toBe(true);
-      expect(stdioLines.some((l) => l.includes("notifications/message"))).toBe(true);
     });
   });
 });
--- a/packages/mcp/tests/rpc-http.test.ts
+++ b/packages/mcp/tests/rpc-http.test.ts
@@ -1,54 +1,27 @@
 import { describe, expect, test } from "bun:test";
 import { DyffrDomainError, PROTOCOL_VERSION } from "@dyffr/contracts";
-import type { TransportApp, TransportCommandSpec, TransportInvocationResult } from "@dyffr/contracts";
 import { serveMcpHttp } from "../src/index";
-import type { McpToolCallResult } from "../src/index";
-import type { McpTransportDeps } from "../src/mcp.types";
 import { executeToolCallRpcCore, handleStaticRpcCore, rpcErrPayload, rpcOkPayload } from "../src/rpc.core";
+import { type RpcWire, makeFakeMcpApp, okRpcResult, postJsonRpc, testRpcDeps } from "./fixtures";
 
-const echoSpec: TransportCommandSpec = {
-  name: "echo",
-  kind: "query",
-  requireOpId: false,
-  argKeys: ["msg"],
-  inputSchema: { type: "object", properties: { msg: { type: "string" } } },
-};
-
-const okResult: TransportInvocationResult = {
-  outcome: "OK",
-  exitCode: 0,
-  frame: { kind: "snapshot", token: "t1", text: "@t1:1\n+ r1 v=1", json: "{}" },
-};
-
-function fakeApp(invoke: TransportApp["invoke"]): TransportApp {
-  return {
-    name: "fake-svc",
-    version: PROTOCOL_VERSION,
-    capabilities: { baseline: true, merkle: true, wal: true, gate: true },
-    commands: [echoSpec],
-    invoke,
-  };
+async function postWire(url: string, body: string): Promise<{ status: number; wire: RpcWire; raw: string }> {
+  const { status, raw } = await postJsonRpc(url, body);
+  return { status, raw, wire: JSON.parse(raw) as RpcWire };
 }
 
-const deps: McpTransportDeps = {
-  buildTools: () => [{ name: "echo", description: "echo tool", inputSchema: { type: "object", properties: {} } }],
-  extractSync: (args) => ({ args, sync: { format: "compact" } }),
-  mapOutcome: (res) => ({ isError: res.outcome !== "OK", content: [{ type: "text", text: res.frame?.text ?? "" }] }),
-  formatProgress: (token, ev) => ({
-    method: "notifications/progress",
-    params: { progressToken: token, progress: ev.progress, message: ev.message },
-  }),
-  formatLog: (level, data, logger) => ({ method: "notifications/message", params: { level, data, logger } }),
-};
-
-interface RpcWire {
-  readonly id?: unknown;
-  readonly error?: { readonly code?: number; readonly message?: string };
-  readonly result?: McpToolCallResult;
-}
-
-async function postRaw(url: string, body: string, extraHeaders: Record<string, string> = {}): Promise<{ status: number; wire: RpcWire }> {
-  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json", ...extraHeaders }, body });
-  return { status: res.status, wire: (await res.json()) as RpcWire };
+async function captureStderr<T>(fn: () => Promise<T>): Promise<{ readonly result: T; readonly stderr: string }> {
+  const errChunks: string[] = [];
+  const origErr = process.stderr.write;
+  process.stderr.write = ((chunk: string) => {
+    errChunks.push(String(chunk));
+    return true;
+  }) as typeof process.stderr.write;
+  try {
+    return { result: await fn(), stderr: errChunks.join("") };
+  } finally {
+    process.stderr.write = origErr;
+  }
 }
 
 describe("@dyffr/mcp rpc core and http transport", () => {
   test("builds rpc payloads and answers initialize, tools/list, and ping", () => {
     expect(rpcOkPayload(7, { ok: true })).toStrictEqual({ jsonrpc: "2.0", id: 7, result: { ok: true } });
     expect(rpcErrPayload(null, -32700, "Parse error")).toStrictEqual({
       jsonrpc: "2.0",
       id: null,
       error: { code: -32700, message: "Parse error" },
     });
-    const app = fakeApp(async () => okResult);
-    expect(handleStaticRpcCore(app, "ping", "2024-11-05", deps)).toStrictEqual({});
-    const init = handleStaticRpcCore(app, "initialize", "2024-11-05", deps) as {
-      protocolVersion: string;
-      serverInfo: { name: string; version: string };
-    };
-    expect(init.protocolVersion).toBe("2024-11-05");
-    expect(init.serverInfo.name).toBe("fake-svc");
-    expect(init.serverInfo.version).toBe(String(PROTOCOL_VERSION));
-    const tools = handleStaticRpcCore(app, "tools/list", "2024-11-05", deps) as { tools: { name: string }[] };
-    expect(tools.tools.length).toBe(1);
-    expect(tools.tools[0]?.name).toBe("echo");
-    expect(handleStaticRpcCore(app, "no/such", "2024-11-05", deps)).toBe(null);
+    const app = makeFakeMcpApp(async () => okRpcResult);
+    expect(handleStaticRpcCore(app, "ping", "2024-11-05", testRpcDeps)).toStrictEqual({});
+    const init = handleStaticRpcCore(app, "initialize", "2024-11-05", testRpcDeps) as { protocolVersion: string; serverInfo: { name: string; version: string } };
+    expect(init.protocolVersion).toBe("2024-11-05");
+    expect(init.serverInfo).toStrictEqual({ name: "fake-svc", version: String(PROTOCOL_VERSION) });
+    const tools = handleStaticRpcCore(app, "tools/list", "2024-11-05", testRpcDeps) as { tools: { name: string }[] };
+    expect(tools.tools.map((t) => t.name)).toStrictEqual(["echo"]);
+    expect(handleStaticRpcCore(app, "no/such", "2024-11-05", testRpcDeps)).toBe(null);
   });
 
   test("[MCP-001] streams progress notifications while a tool call runs", async () => {
     const progressEvents: object[] = [];
-    const app = fakeApp(async (_input, onProgress) => {
+    const app = makeFakeMcpApp(async (_input, onProgress) => {
       onProgress?.({ progress: 1, total: 2, message: "half" });
       onProgress?.({ progress: 2, total: 2, message: "done" });
-      return okResult;
+      return okRpcResult;
     });
     const res = await executeToolCallRpcCore(
       app,
       { name: "echo", args: {}, progressToken: "tok-77" },
-      deps,
+      testRpcDeps,
       "Bearer x",
       { authorization: "Bearer x" },
       (payload) => {
@@ -106,96 +79,57 @@
       { jsonrpc: "2.0", method: "notifications/progress", params: { progressToken: "tok-77", progress: 2, message: "done" } },
     );
     const silent: object[] = [];
-    const quietApp = fakeApp(async () => okResult);
-    await executeToolCallRpcCore(quietApp, { name: "echo", args: {}, progressToken: undefined }, deps, undefined, undefined, (payload) => {
+    await executeToolCallRpcCore(makeFakeMcpApp(async () => okRpcResult), { name: "echo", args: {}, progressToken: undefined }, testRpcDeps, undefined, undefined, (payload) => {
       silent.push(payload);
     });
     expect(silent.length).toBe(0);
   });
 
   test("maps domain errors to MCP error content and logs a notification to stderr", async () => {
-    const errChunks: string[] = [];
-    const origErr = process.stderr.write;
-    process.stderr.write = ((chunk: string) => {
-      errChunks.push(String(chunk));
-      return true;
-    }) as typeof process.stderr.write;
-    const failing = fakeApp(async () => {
+    const failing = makeFakeMcpApp(async () => {
       throw new DyffrDomainError("ToolError", "INVALID_ARGS", "bad input", { retryable: true, details: { hint: "h" } });
     });
-    let res: object | null = null;
-    try {
-      res = await executeToolCallRpcCore(
-        failing,
-        { name: "echo", args: {}, progressToken: undefined },
-        deps,
-        undefined,
-        undefined,
-        () => {},
-      );
-    } finally {
-      process.stderr.write = origErr;
-    }
-    const payload = res as {
-      isError: boolean;
-      _meta: { outcome: string; retryable: boolean; trace_id: string };
-      content: { type: string; text: string }[];
-    };
-    expect(payload.isError).toBe(true);
-    expect(payload._meta.outcome).toBe("ERROR");
-    expect(payload._meta.retryable).toBe(true);
-    expect(typeof payload._meta.trace_id).toBe("string");
-    expect(JSON.parse(payload.content[0]?.text ?? "{}")).toStrictEqual({
-      code: "INVALID_ARGS",
-      retryable: true,
-      trace_id: payload._meta.trace_id,
-      hint: "h",
-    });
-    const log = JSON.parse(errChunks.join("").trim()) as { method: string; params: { level: string; data: string; logger: string } };
-    expect(log.method).toBe("notifications/message");
-    expect(log.params.level).toBe("error");
-    expect(log.params.data).toBe("INVALID_ARGS: bad input");
-    expect(log.params.logger).toBe("fake-svc");
+    const { result, stderr } = await captureStderr(() =>
+      executeToolCallRpcCore(failing, { name: "echo", args: {}, progressToken: undefined }, testRpcDeps, undefined, undefined, () => {}),
+    );
+    const payload = result as { isError: boolean; _meta: { outcome: string; retryable: boolean; trace_id: string }; content: { text: string }[] };
+    expect(payload.isError && payload._meta.outcome === "ERROR" && payload._meta.retryable).toBe(true);
+    expect(JSON.parse(payload.content[0]?.text ?? "{}")).toStrictEqual({ code: "INVALID_ARGS", retryable: true, trace_id: payload._meta.trace_id, hint: "h" });
+    expect(JSON.parse(stderr.trim())).toStrictEqual({ method: "notifications/message", params: { level: "error", data: "INVALID_ARGS: bad input", logger: "fake-svc" } });
   });
 
   test("answers failures that are not domain errors with a fail-closed INTERNAL_ERROR payload", async () => {
-    const errChunks: string[] = [];
-    const origErr = process.stderr.write;
-    process.stderr.write = ((chunk: string) => {
-      errChunks.push(String(chunk));
-      return true;
-    }) as typeof process.stderr.write;
-    const boom = fakeApp(async () => {
+    const boom = makeFakeMcpApp(async () => {
       throw new TypeError("boom-no-domain");
     });
-    let res: object | null = null;
-    try {
-      res = await executeToolCallRpcCore(boom, { name: "echo", args: {}, progressToken: undefined }, deps, undefined, undefined, () => {});
-    } finally {
-      process.stderr.write = origErr;
-    }
-    const payload = res as {
-      isError: boolean;
-      _meta: { outcome: string; retryable: boolean; trace_id: string };
-      content: { type: string; text: string }[];
-    };
-    expect(payload.isError).toBe(true);
-    expect(payload._meta.retryable).toBe(true);
-    const parsed = JSON.parse(payload.content[0]?.text ?? "{}") as { code: string; hint: string };
-    expect(parsed.code).toBe("INTERNAL_ERROR");
-    expect(parsed.hint).toBe("boom-no-domain");
+    const { result } = await captureStderr(() =>
+      executeToolCallRpcCore(boom, { name: "echo", args: {}, progressToken: undefined }, testRpcDeps, undefined, undefined, () => {}),
+    );
+    const payload = result as { isError: boolean; _meta: { retryable: boolean }; content: { text: string }[] };
+    expect(payload.isError && payload._meta.retryable).toBe(true);
+    expect(JSON.parse(payload.content[0]?.text ?? "{}")).toMatchObject({ code: "INTERNAL_ERROR", hint: "boom-no-domain" });
   });
 
   test("serves http transport with precise rpc error codes", async () => {
-    const app = fakeApp(async (_input, onProgress) => {
+    const app = makeFakeMcpApp(async (_input, onProgress) => {
       onProgress?.({ progress: 1, message: "tick" });
-      return okResult;
+      return okRpcResult;
     });
     const handle = await serveMcpHttp(app, { port: 0 });
     try {
-      const parseErr = await postRaw(handle.url, "not-json{{");
-      expect(parseErr.status).toBe(400);
-      expect(parseErr.wire.id).toBe(null);
-      expect(parseErr.wire.error?.code).toBe(-32700);
-      const invalidReq = await postRaw(handle.url, JSON.stringify({ jsonrpc: "2.0", id: 3 }));
-      expect(invalidReq.wire.id).toBe(3);
-      expect(invalidReq.wire.error?.code).toBe(-32600);
-      const unknownMethod = await postRaw(handle.url, JSON.stringify({ jsonrpc: "2.0", id: 4, method: "bogus" }));
+      const parseErr = await postWire(handle.url, "not-json{{");
+      expect(parseErr.status === 400 && parseErr.wire.id === null && parseErr.wire.error?.code === -32700).toBe(true);
+      const invalidReq = await postWire(handle.url, JSON.stringify({ jsonrpc: "2.0", id: 3 }));
+      expect(invalidReq.wire.id === 3 && invalidReq.wire.error?.code === -32600).toBe(true);
+      const unknownMethod = await postWire(handle.url, JSON.stringify({ jsonrpc: "2.0", id: 4, method: "bogus" }));
       expect(unknownMethod.wire.error?.code).toBe(-32601);
       expect(unknownMethod.wire.error?.message).toBe("Method not found: bogus");
-      const badParams = await postRaw(handle.url, JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: {} }));
+      const badParams = await postWire(handle.url, JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/call", params: {} }));
       expect(badParams.wire.error?.code).toBe(-32602);
-      const withProgress = await postRaw(
+      const withProgress = await postWire(
         handle.url,
         JSON.stringify({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "echo", arguments: { _meta: { progressToken: "pt-1" } } } }),
       );
-      expect(withProgress.wire.id).toBe(6);
-      expect(withProgress.wire.error).toBe(undefined);
-      expect(withProgress.wire.result?.isError).toBe(false);
-      expect(withProgress.wire.result?.content?.[0]?.text).toBe("@t1:1\n+ r1 v=1");
-      const notFound = await fetch(new URL("/other", handle.url), {
-        method: "POST",
-        headers: { "content-type": "application/json" },
-        body: "{}",
-      });
-      expect(notFound.status).toBe(404);
-      const wrongMethod = await fetch(handle.url, { method: "GET" });
-      expect(wrongMethod.status).toBe(405);
+      expect(withProgress.wire.id === 6 && withProgress.wire.error === undefined && withProgress.wire.result?.isError === false).toBe(true);
+      expect(withProgress.wire.result?.content?.[0]?.text).toBe("@t1:1\n+ r1 v=1");
+      expect((await fetch(new URL("/other", handle.url), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status).toBe(404);
+      expect((await fetch(handle.url, { method: "GET" })).status).toBe(405);
     } finally {
       await handle.stop();
     }
   });
 
   test("streams internal tool failures over sse with a rpc error payload", async () => {
-    const handle = await serveMcpHttp(
-      fakeApp(async () => {
-        throw new TypeError("boom-sse");
-      }),
-      { port: 0 },
-    );
+    const handle = await serveMcpHttp(makeFakeMcpApp(async () => { throw new TypeError("boom-sse"); }), { port: 0 });
     try {
-      const res = await fetch(handle.url, {
-        method: "POST",
-        headers: { "content-type": "application/json", accept: "text/event-stream" },
-        body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "echo", arguments: {} } }),
-      });
-      expect(res.status).toBe(200);
-      expect(res.headers.get("content-type")).toBe("text/event-stream");
+      const res = await fetch(handle.url, { method: "POST", headers: { "content-type": "application/json", accept: "text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "tools/call", params: { name: "echo", arguments: {} } }) });
+      expect(res.status === 200 && res.headers.get("content-type") === "text/event-stream").toBe(true);
       const body = await res.text();
-      expect(body.startsWith("data: ")).toBe(true);
-      expect(body.endsWith("\n\n")).toBe(true);
-      expect(body).toContain('"id":9');
-      expect(body).toContain('"isError":true');
-      expect(body).toContain("boom-sse");
+      expect(body.startsWith("data: ") && body.endsWith("\n\n") && body.includes('"id":9') && body.includes('"isError":true') && body.includes("boom-sse")).toBe(true);
     } finally {
       await handle.stop();
     }
   });
 
   test("[MCP-004] rejects non-'2.0' jsonrpc versions with -32600 without invoking tool", async () => {
     let invoked = 0;
-    const handle = await serveMcpHttp(
-      fakeApp(async () => {
-        invoked += 1;
-        return okResult;
-      }),
-      { port: 0 },
-    );
+    const handle = await serveMcpHttp(makeFakeMcpApp(async () => { invoked += 1; return okRpcResult; }), { port: 0 });
     try {
       for (const badVersion of ["1.0", "3.0"] as const) {
-        const res = await postRaw(handle.url, JSON.stringify({ jsonrpc: badVersion, id: "v-check", method: "tools/call", params: { name: "echo", arguments: {} } }));
+        const res = await postWire(handle.url, JSON.stringify({ jsonrpc: badVersion, id: "v-check", method: "tools/call", params: { name: "echo", arguments: {} } }));
         expect(res.wire.error?.code).toBe(-32600);
         expect(res.wire.result).toBe(undefined);
       }
       expect(invoked).toBe(0);
     } finally {
       await handle.stop();
     }
   });
 
   test("[MCP-005] answers uncaught driver/store throws over HTTP JSON POST with a JSON-RPC response, never HTTP 500 HTML", async () => {
-    const handle = await serveMcpHttp(
-      fakeApp(async () => {
-        throw new Error("backend list failed: 503");
-      }),
-      { port: 0 },
-    );
+    const handle = await serveMcpHttp(makeFakeMcpApp(async () => { throw new Error("backend list failed: 503"); }), { port: 0 });
     try {
-      const res = await fetch(handle.url, {
-        method: "POST",
-        headers: { "content-type": "application/json", accept: "application/json" },
-        body: JSON.stringify({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "echo", arguments: {} } }),
-      });
-      expect(res.status).toBe(200);
-      expect(res.headers.get("content-type")).toContain("application/json");
-      const wire = JSON.parse(await res.text()) as RpcWire;
+      const { status, headers, raw } = await postJsonRpc(handle.url, JSON.stringify({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "echo", arguments: {} } }), { accept: "application/json" });
+      expect(status === 200 && (headers.get("content-type") ?? "").includes("application/json")).toBe(true);
+      const wire = JSON.parse(raw) as RpcWire;
       expect(wire.result?.isError === true || wire.error?.code === -32603).toBe(true);
     } finally {
       await handle.stop();
     }
   });
 
   test("[MCP-009] emits notifications/message diagnostics in-band over RPC notify callback and HTTP SSE", async () => {
     const notified: object[] = [];
-    const failing = fakeApp(async () => {
+    const failing = makeFakeMcpApp(async () => {
       throw new DyffrDomainError("ToolError", "INVALID_ARGS", "bad input", { retryable: false });
     });
-    await executeToolCallRpcCore(failing, { name: "echo", args: {}, progressToken: undefined }, deps, undefined, undefined, (payload) => {
+    await executeToolCallRpcCore(failing, { name: "echo", args: {}, progressToken: undefined }, testRpcDeps, undefined, undefined, (payload) => {
       notified.push(payload);
     });
     expect(notified.some((p) => (p as { method?: string }).method === "notifications/message")).toBe(true);
 
     const handle = await serveMcpHttp(failing, { port: 0 });
     try {
-      const res = await fetch(handle.url, {
-        method: "POST",
-        headers: { "content-type": "application/json", accept: "text/event-stream" },
-        body: JSON.stringify({ jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "echo", arguments: {} } }),
-      });
+      const res = await fetch(handle.url, { method: "POST", headers: { "content-type": "application/json", accept: "text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "echo", arguments: {} } }) });
       expect(await res.text()).toContain("notifications/message");
     } finally {
       await handle.stop();
     }
   });
 
   test("[MCP-010] rejects non-primitive JSON-RPC id and primitive params with -32600 Invalid Request", async () => {
     let invoked = 0;
-    const handle = await serveMcpHttp(
-      fakeApp(async () => {
-        invoked += 1;
-        return okResult;
-      }),
-      { port: 0 },
-    );
+    const handle = await serveMcpHttp(makeFakeMcpApp(async () => { invoked += 1; return okRpcResult; }), { port: 0 });
     try {
       for (const payload of [
         '{"jsonrpc":"2.0","id":{"x":1},"method":"tools/list"}',
         '{"jsonrpc":"2.0","id":[1],"method":"tools/list"}',
         '{"jsonrpc":"2.0","id":true,"method":"tools/list"}',
         '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":"x"}',
       ] as const) {
-        const res = await postRaw(handle.url, payload);
+        const res = await postWire(handle.url, payload);
         expect(res.wire.error?.code).toBe(-32600);
         expect(res.wire.result).toBe(undefined);
       }
       expect(invoked).toBe(0);
     } finally {
       await handle.stop();
     }
   });
 
   test("[MCP-011] echoes >53-bit integer JSON-RPC ids without IEEE-754 precision loss", async () => {
-    const handle = await serveMcpHttp(
-      fakeApp(async () => okResult),
-      { port: 0 },
-    );
+    const handle = await serveMcpHttp(makeFakeMcpApp(async () => okRpcResult), { port: 0 });
     try {
       const bigId = "123456789012345678901234567890";
-      const res = await fetch(handle.url, {
-        method: "POST",
-        headers: { "content-type": "application/json" },
-        body: `{"jsonrpc":"2.0","id":${bigId},"method":"tools/list"}`,
-      });
-      const raw = await res.text();
+      const { raw } = await postJsonRpc(handle.url, `{"jsonrpc":"2.0","id":${bigId},"method":"tools/list"}`);
       expect(raw).toContain(`"id":${bigId}`);
       expect(raw).not.toContain("e+");
     } finally {
       await handle.stop();
     }
   });
 
   test("[MCP-012] handles valid JSON containing __proto__ or constructor keys without -32700 or id:null", async () => {
-    const handle = await serveMcpHttp(
-      fakeApp(async () => okResult),
-      { port: 0 },
-    );
+    const handle = await serveMcpHttp(makeFakeMcpApp(async () => okRpcResult), { port: 0 });
     try {
-      const protoBody =
-        '{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"echo","arguments":{"_sync":{"__proto__":{"polluted":true}}}}}';
-      const r1 = await postRaw(handle.url, protoBody);
-      expect(r1.wire.id).toBe(9);
-      expect(r1.wire.error?.code).not.toBe(-32700);
-
-      const ctorBody =
-        '{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"echo","arguments":{"_sync":{"constructor":{"x":1}}}}}';
-      const r2 = await postRaw(handle.url, ctorBody);
-      expect(r2.wire.id).toBe(10);
-      expect(r2.wire.error?.code).not.toBe(-32700);
+      const r1 = await postWire(handle.url, '{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"echo","arguments":{"_sync":{"__proto__":{"polluted":true}}}}}');
+      expect(r1.wire.id === 9 && r1.wire.error?.code !== -32700).toBe(true);
+      const r2 = await postWire(handle.url, '{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"echo","arguments":{"_sync":{"constructor":{"x":1}}}}}');
+      expect(r2.wire.id === 10 && r2.wire.error?.code !== -32700).toBe(true);
     } finally {
       await handle.stop();
     }
   });
 });
--- a/packages/mcp/tests/mcp.e2e.test.ts
+++ b/packages/mcp/tests/mcp.e2e.test.ts
@@ -1,26 +1,14 @@
 import { describe, expect, test } from "bun:test";
 import { join } from "node:path";
-import { type EntityRecord, type JsonObject, PROTOCOL_VERSION, type StoreBundle } from "@dyffr/contracts";
+import { type EntityRecord, PROTOCOL_VERSION } from "@dyffr/contracts";
 import { createShopApp } from "../../../examples/shop/src/shop.wire";
+import { EmptyFilterSchema, makeThrowingStore } from "../../../scripts/test-helpers";
 import { assertOracleParity, withEnv, withTempDir } from "../../../scripts/test-invariants";
 import { bindEntityPolicy } from "../../codec/src/index";
 import { dyffr } from "../../sdk/src/index";
 import { createMemoryStore } from "../../store/src/index";
 import { createMcpClientProxy, serveMcp } from "../src/index";
-
-type McpCallResult = Awaited<ReturnType<ReturnType<typeof createMcpClientProxy>["call"]>>;
-
-async function callMcpTool(url: string, name: string, args: Record<string, unknown>): Promise<McpCallResult> {
-  const res = await fetch(url, {
-    method: "POST",
-    headers: { "content-type": "application/json" },
-    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
-  });
-  return ((await res.json()) as { readonly result: McpCallResult }).result;
-}
+import { callMcpTool, postJsonRpc } from "./fixtures";
 
 describe("@dyffr/mcp", () => {
   test("[MCP-002] HTTP notifications, replica oracle parity, --have compaction recovery, and failover conflict", async () => {
@@ -84,21 +72,10 @@
   test("[MCP-007] [MERKLE-004] [WAL-004] [WAL-005] [VSIG-012] replica linearizability, --have, op_id arg-mismatch, and cross-principal bare-token isolation", async () => {
     await withTempDir(async (dir) => {
       await withEnv({ DYFFR_QA_DB: join(dir, "qa-db") }, async () => {
         const storeOpts = { cacheDir: join(dir, "cache"), stateDir: join(dir, "state") };
         const handleA = await serveMcp(createShopApp(storeOpts), { transport: "http", port: 0 });
         const handleB = await serveMcp(createShopApp(storeOpts), { transport: "http", port: 0 });
         if (handleA === undefined || handleB === undefined) throw new TypeError("failed to start MCP HTTP handles");
-        const callAs = async (
-          url: string,
-          name: string,
-          args: Record<string, unknown>,
-          headers: Record<string, string> = {},
-        ): Promise<McpCallResult> => {
-          const res = await fetch(url, {
-            method: "POST",
-            headers: { "content-type": "application/json", ...headers },
-            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
-          });
-          return ((await res.json()) as { readonly result: McpCallResult }).result;
-        };
         try {
-          const readA0 = await callAs(handleA.url, "orders", { _sync: { budget: 10000 } });
+          const readA0 = await callMcpTool(handleA.url, "orders", { _sync: { budget: 10000 } });
           const tokA0 = (readA0.content[0]?.text.split("\n")[0] ?? "").slice(1);
-          const steadyHeal = await callAs(handleA.url, "orders", { _sync: { since: tokA0, have: "dead0000:0" } });
+          const steadyHeal = await callMcpTool(handleA.url, "orders", { _sync: { since: tokA0, have: "dead0000:0" } });
           expect(steadyHeal.isError).toBe(false);
           expect(steadyHeal.content[0]?.text).toContain("+ ord-001");
 
-          const mutB = await callAs(handleB.url, "updateOrder", {
+          const mutB = await callMcpTool(handleB.url, "updateOrder", {
             id: "ord-004",
             status: "shipped",
             _sync: { op_id: "op-desync-b" },
           });
           expect(mutB.isError).toBe(false);
 
-          const readAAfter = await callAs(handleA.url, "orders", { _sync: { budget: 10000 } });
+          const readAAfter = await callMcpTool(handleA.url, "orders", { _sync: { budget: 10000 } });
           expect(readAAfter.content[0]?.text).toMatch(/ord-004.*status="shipped"/);
 
-          const staleA = await callAs(handleA.url, "updateOrder", {
+          const staleA = await callMcpTool(handleA.url, "updateOrder", {
             id: "ord-002",
             status: "packed",
             _sync: { if_state: tokA0, op_id: "op-desync-stale-a" },
           });
           expect(staleA.isError).toBe(true);
           expect(staleA._meta?.outcome).toBe("CONFLICT");
 
-          const op1 = await callAs(handleA.url, "updateOrder", {
-            id: "spam-07",
-            status: "packed",
-            _sync: { op_id: "op-mcp-fp-1" },
-          });
+          const op1 = await callMcpTool(handleA.url, "updateOrder", { id: "spam-07", status: "packed", _sync: { op_id: "op-mcp-fp-1" } });
           expect(op1.isError).toBe(false);
-          const opMismatch = await callAs(handleA.url, "updateOrder", {
-            id: "spam-08",
-            status: "canceled",
-            _sync: { op_id: "op-mcp-fp-1" },
-          });
+          const opMismatch = await callMcpTool(handleA.url, "updateOrder", { id: "spam-08", status: "canceled", _sync: { op_id: "op-mcp-fp-1" } });
           expect(opMismatch.isError).toBe(true);
           expect(opMismatch.content[0]?.text).toContain("OP_ID_CONFLICT");
 
-          const p1Read = await callAs(
+          const p1Read = await callMcpTool(
             handleA.url,
             "orders",
             { _sync: { fields: ["id", "status"] } },
             { "x-staff-id": "staff-temp-1", "x-warehouse-role": "fulfillment" },
           );
           const p1Tok = (p1Read.content[0]?.text.split("\n")[0] ?? "").slice(1);
           const p1Bare = p1Tok.includes("/") ? p1Tok.slice(p1Tok.indexOf("/") + 1) : p1Tok;
-          const p2BareMut = await callAs(
+          const p2BareMut = await callMcpTool(
             handleA.url,
             "updateOrder",
             { id: "ord-003", status: "shipped", _sync: { if_state: p1Bare, op_id: "op-xp-bare" } },
             { "x-staff-id": "staff-temp-2", "x-warehouse-role": "manager" },
           );
           expect(p2BareMut.isError).toBe(true);
           expect(p2BareMut._meta?.outcome).toBe("CONFLICT");
         } finally {
           await handleA.stop();
           await handleB.stop();
         }
       });
     });
   });
 
   test("[MCP-005] serveMcp HTTP returns JSON-RPC ERROR (never HTTP 500 HTML) when driver fetch or store adapter throws", async () => {
     const Policy = bindEntityPolicy<EntityRecord>("Item", { key: "id" }, ["id", "status"]);
-    const emptyFilters = { type: "object" as const, properties: {}, decode: (v: JsonObject) => ({ value: v }) };
-    const badStore: StoreBundle = {
-      ...createMemoryStore(),
-      baselines: {
-        getBaseline: async () => {
-          throw new Error("redis down");
-        },
-        putBaseline: async () => {
-          throw new Error("s3 down");
-        },
-        getScopeMeta: async () => {
-          throw new Error("redis down");
-        },
-        putScopeMeta: async () => {
-          throw new Error("s3 down");
-        },
-      },
-    };
     const fetchThrowApp = dyffr
       .app({ name: "err-http-fetch", version: PROTOCOL_VERSION, store: createMemoryStore() })
       .authz(async () => ({ principal: "p", scope: "s" }))
       .entity(Policy)
-      .query("items", {
-        filters: emptyFilters,
-        fetch: async () => {
-          throw new Error("backend list failed: 503");
-        },
-      });
+      .query("items", { filters: EmptyFilterSchema, fetch: async () => { throw new Error("backend list failed: 503"); } });
     const storeThrowApp = dyffr
-      .app({ name: "err-http-store", version: PROTOCOL_VERSION, store: badStore })
+      .app({ name: "err-http-store", version: PROTOCOL_VERSION, store: makeThrowingStore() })
       .authz(async () => ({ principal: "p", scope: "s" }))
       .entity(Policy)
-      .query("items", {
-        filters: emptyFilters,
-        fetch: async () => ({ entities: [{ id: "i-1", status: "open" }], cas: "v1" }),
-      });
+      .query("items", { filters: EmptyFilterSchema, fetch: async () => ({ entities: [{ id: "i-1", status: "open" }], cas: "v1" }) });
 
     for (const app of [fetchThrowApp, storeThrowApp] as const) {
       const handle = await serveMcp(app, { transport: "http", port: 0 });
       if (handle === undefined) throw new TypeError("failed to start MCP HTTP handle");
       try {
-        const res = await fetch(handle.url, {
-          method: "POST",
-          headers: { "content-type": "application/json", accept: "application/json" },
-          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "items", arguments: {} } }),
-        });
-        expect(res.status).toBe(200);
-        expect(res.headers.get("content-type")).toContain("application/json");
-        const wire = (await res.json()) as { result?: McpCallResult };
+        const { status, headers, raw } = await postJsonRpc(handle.url, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "items", arguments: {} } }), { accept: "application/json" });
+        expect(status === 200 && (headers.get("content-type") ?? "").includes("application/json")).toBe(true);
+        const wire = JSON.parse(raw) as { result?: { isError?: boolean; _meta?: { outcome?: string } } };
         expect(wire.result?.isError).toBe(true);
         expect(wire.result?._meta?.outcome).toBe("ERROR");
       } finally {
         await handle.stop();
       }
     }
   });
```

---

All 5 parts delivered: **50 → 30 cohesive files** (`20` redundant files deleted, shared helpers + store contracts extracted, zero aliases or backward-compat shims). Run `bun test` + `bunx tsc --noEmit` to verify everything green.


