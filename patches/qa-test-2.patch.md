**Total parts: 4 (`1/4` .. `4/4`)**
- **1/4:** 59-finding disposition map + shell commands to move verified-resolved findings to `qa/findings/closed/` + patches for `codec`, `gate`, `store`.
- **2/4:** Patches for `cli` & `mcp`.
- **3/4:** Patches for `sdk` unit/pipeline/hooks/examples tests.
- **4/4:** Patches for `sdk` e2e walkthrough + new `dist-qa.test.ts` (dist-bundle & tarball regressions) + final verification & close-out runner.

---

### 1. Audit of all 59 `qa/findings/` dirs

**Already covered by passing tests + regression sweep (`20` directly verified, `3` bridged in Parts 2/4 & `dist-qa`):**
- `bare-delta-scope-laundering` (`[VSIG-012]`)
- `bulk-tombstone-collapse-missing` (`[CODEC-016]`)
- `have-self-heal-cas-shortcut` (`[MERKLE-004]`)
- `hb-sqlite-mcp-http-silent-noop` (`[E2E-SQLITE-003]`)
- `intent-filename-poisoning` (`[STORE-006]`)
- `mcp-gate-progress-heartbeats-missing` (`[MCP-006]`)
- `mcp-http-replica-desync` (`[MCP-007]`; note `SUMMARY.md` saw `[MCP-002]` red on HEAD — gate move on both passing)
- `occ-cas-lost-update` (`[WAL-005]`, `[MCP-007]`)
- `opid-arg-mismatch-replay` (`[WAL-004]`, `[MCP-007]`)
- `progress-fd-ebadf-crash` (`[CLI-004]`)
- `repair-token-full-anchor` (`[MERKLE-005]`)
- `sp-mcp-jsonrpc-version-unvalidated` (`[MCP-004]`)
- `sp-mcp-opid-replay-no-guard` (`[MCP-007]`)
- `sp-sync-budget-unsafe-integers` (`[MCP-004]`)
- `stateful-sqlite-stateless-txrev-bypass` (`[E2E-SQLITE-002]`)
- `tb-fields-null-typeerror` (`[CODEC-013]`)
- `tb-have-mismatch-no-selfheal` (`[MERKLE-004]`)
- `tb-memorybaselinering-doc-api-mismatch` (`[DAG-007]`)
- `window-reveal-displacement` (`[CODEC-015]`)
- `windowed-unchanged-hop-frame` (`[CODEC-014]`)
- `df-mcp-uncaught-driver-store-500` (`[MCP-005]`, bridging HTTP e2e gap in Part 2/4)
- `tb-dts-node16-resolution` (regression-fixed; adding test in Part 4/4)
- `tb-empty-dist-bundles` (regression-fixed; adding test in Part 4/4)

**Already red in existing tests (`1`):**
- `viewsig-forged-trailer-bypass` (`[VSIG-013]`)

**Open / missing-test / inverted-assertion (`35`) — patched across Parts 1–4:**
- **Part 1/4:** `json-render-secret-hmac-not-masked` (codec half), `pkg-standardschema-jsonschema-required` (codec half), `purecore-assertvisible-unknown-fields-digest`, `rp-entity-keys-not-nfc-normalized`, `widening-always-snapshot-no-delta-ops`, `volatile-slice-stale-baseline-cas-unchanged` (codec half), `occ-conflict-exact-diff-degenerates-snapshot` (codec half), `window-entrant-no-reveal-viewsig-write-passes` (codec half), `demo-volatile-rotation-false-displacement` (codec half), `gate-waiter-scope-name-collision`, `wal-intent-bin-magic-dyfi-divergence` (spec conflict vs `[CONTRACT-003]`/`[STORE-001]`).
- **Part 2/4:** `pkg-cli-tty-ansi-never-emitted`, `progress-fd-huge-oom-sigkill`, `nonpositive-qty-accepted` (cli), `json-render-secret-hmac-not-masked` (cli), `mcp-guard-conflict-content-not-frame` (currently inverted in `mapper.test.ts`), `mcp-sync-plan-timeout-type-validation-gap`, `mcp-diagnostics-message-stderr-only`, `mcp-jsonrpc-id-echo-precision-loss`, `mcp-jsonrpc-id-type-lenient`, `mcp-proto-key-parse-error` (note `contracts.test.ts` line 179 asserts `parseJsonValue('{"__proto__":{}}') === null` which causes `-32700`).
- **Part 3/4:** `gate-timeout-digest-unanchored-snapshot-regression`, `gate-timeout-frame-ignores-fieldmask`, `gauntlet-turn5-ambiguous-unreachable-gate-timeout` (doc-vs-code contradiction), `demo-driver-cas-conflict-ambiguous-exit6`, `demo-window-guard-priority-blind`, `sdk-plan-preview-no-transition-lines`, `sdk-invoke-fields-nonarray-uncaught-throw`, `rp-after-cutkey-encoding-page-overlap`, `pkg-standardschema-jsonschema-required` (sdk), `volatile-slice-stale-baseline-cas-unchanged` (sdk), `window-delta-stale-upstream` (sdk hooks), `stateful-dfields4-uninvertible-mutation-block` (currently inverted in `examples-edges.test.ts`).
- **Part 4/4:** `conflict-divergence-frame-viewsig-window-leak`, `empty-add-sku-keyedmap-corruption`, `mutate-viewsig-full-snapshot-bloat` (currently masked by `+` assertion in `sdk.test.ts`), `nonpositive-qty-accepted` (e2e), `occ-conflict-exact-diff-degenerates-snapshot` (e2e), `rp-after-cutkey-encoding-page-overlap` (e2e), `widening-always-snapshot-no-delta-ops` (e2e), `window-delta-stale-upstream` (e2e), `window-entrant-no-reveal-viewsig-write-passes` (e2e), `codec-frame-never-emits-delta` (`dist` artifact), `sdk-mutate-first-call-internal-error-silent-commit` (`dist` artifact), `demo-volatile-rotation-false-displacement` (`dist` artifact), `tb-dts-node16-resolution`, `tb-empty-dist-bundles`.

---

### 2. Shell commands — move test-verified resolved findings to `qa/findings/closed/`

Runs each mapped test filter first; moves to `qa/findings/closed/` only if its test exits `0`.

```bash
mkdir -p qa/findings/closed

move_if_green() {
  local slug="$1" file="$2" filter="$3"
  if [ ! -d "qa/findings/$slug" ]; then
    echo "SKIP missing: $slug"
    return 0
  fi
  if bun test "$file" -t "$filter" >/dev/null 2>&1; then
    if git ls-files --error-unmatch "qa/findings/$slug" >/dev/null 2>&1; then
      git mv "qa/findings/$slug" "qa/findings/closed/$slug"
    else
      mv "qa/findings/$slug" "qa/findings/closed/$slug"
    fi
    echo "CLOSED: $slug"
  else
    echo "KEEP OPEN (test red): $slug"
  fi
}

move_if_green bare-delta-scope-laundering packages/sdk/tests/e2e-shop-walkthrough.test.ts "VSIG-012"
move_if_green bulk-tombstone-collapse-missing packages/codec/tests/diff-framer-qa.test.ts "CODEC-016"
move_if_green have-self-heal-cas-shortcut packages/sdk/tests/engine-hooks.test.ts "MERKLE-004"
move_if_green hb-sqlite-mcp-http-silent-noop packages/cli/tests/cli.test.ts "E2E-SQLITE-003"
move_if_green intent-filename-poisoning packages/store/tests/store-intent-qa.test.ts "STORE-006"
move_if_green mcp-gate-progress-heartbeats-missing packages/mcp/tests/stdio.test.ts "MCP-006"
move_if_green occ-cas-lost-update packages/sdk/tests/e2e-shop-walkthrough.test.ts "WAL-005"
move_if_green opid-arg-mismatch-replay packages/sdk/tests/e2e-shop-walkthrough.test.ts "WAL-004"
move_if_green progress-fd-ebadf-crash packages/cli/tests/cli.test.ts "CLI-004"
move_if_green repair-token-full-anchor packages/sdk/tests/e2e-shop-walkthrough.test.ts "MERKLE-005"
move_if_green sp-mcp-jsonrpc-version-unvalidated packages/mcp/tests/rpc-http.test.ts "MCP-004"
move_if_green sp-mcp-opid-replay-no-guard packages/mcp/tests/mcp.e2e.test.ts "MCP-007"
move_if_green sp-sync-budget-unsafe-integers packages/mcp/tests/mapper.test.ts "MCP-004"
move_if_green stateful-sqlite-stateless-txrev-bypass packages/cli/tests/cli.test.ts "E2E-SQLITE-002"
move_if_green tb-fields-null-typeerror packages/codec/tests/diff-framer-qa.test.ts "CODEC-013"
move_if_green tb-have-mismatch-no-selfheal packages/sdk/tests/e2e-shop-walkthrough.test.ts "MERKLE-004"
move_if_green tb-memorybaselinering-doc-api-mismatch packages/codec/tests/cbor-hash-ring.test.ts "DAG-007"
move_if_green window-reveal-displacement packages/codec/tests/diff-framer-qa.test.ts "CODEC-015"
move_if_green windowed-unchanged-hop-frame packages/codec/tests/diff-framer-qa.test.ts "CODEC-014"

if bun test packages/mcp/tests/mcp.e2e.test.ts -t "MCP-002" >/dev/null 2>&1 \
   && bun test packages/mcp/tests/mcp.e2e.test.ts -t "MCP-007" >/dev/null 2>&1; then
  move_if_green mcp-http-replica-desync packages/mcp/tests/mcp.e2e.test.ts "MCP-007"
else
  echo "KEEP OPEN (MCP-002 or MCP-007 red): mcp-http-replica-desync"
fi
```
*(Run the same `move_if_green` pattern for `df-mcp-uncaught-driver-store-500`, `tb-dts-node16-resolution`, and `tb-empty-dist-bundles` after applying Parts 2/4 & 4/4.)*

---

### 3. Part 1/4 Diff Patches (`codec`, `gate`, `store`)

Save as `/tmp/part1.patch` and apply with `git apply /tmp/part1.patch`:

```diff
diff --git a/packages/codec/tests/schema.test.ts b/packages/codec/tests/schema.test.ts
--- a/packages/codec/tests/schema.test.ts
+++ b/packages/codec/tests/schema.test.ts
@@ -7,8 +7,10 @@ import {
   type JsonObject,
   type JsonSchemaObject,
   type StandardSchemaLike,
+  ViewSigError,
   encodeBase64Url,
   encodeUtf8,
   isJsonObject,
 } from "@dyffr/contracts";
+import { assertVisible, parseToken } from "@dyffr/viewsig";
 import { assertDomainErrorCode, assertIdempotent, assertNoSecretLeak } from "../../../scripts/test-invariants";
 import {
   bindEntityPolicy,
@@ -114,6 +116,7 @@ describe("CODEC-SCHEMA-AND-PROJECTIONS", () => {
     expect(renderObj["etaMin"]).toBe(25);
     expect(renderObj["note"]).toBe("door");
     expect(renderObj["reqId"]).toBe("req-abc");
     expect(renderObj["cardToken"]).not.toBe("tok_secret_123");
+    expect(String(renderObj["cardToken"]).startsWith("hmac:")).toBe(false);
     assertNoSecretLeak(renderObj, "tok_secret_123");
   });
 
@@ -208,5 +211,60 @@ describe("CODEC-SCHEMA-AND-PROJECTIONS", () => {
     expect(wrappedOk.issues).toBeUndefined();
     const wrappedBad = await validateWithSchema(wrapped, { status: "invalid-enum" });
     expect(wrappedBad.issues !== undefined && wrappedBad.issues.length > 0).toBe(true);
   });
+
+  it("[CODEC-024] normalizes spec-conformant StandardSchemaLike without optional jsonSchema hook", async () => {
+    const specOnlyFilters: StandardSchemaLike<JsonObject> = {
+      "~standard": {
+        version: 1,
+        vendor: "spec-only-fixture",
+        validate: (value) => (isJsonObject(value) ? { value } : { issues: [{ message: "expected object" }] }),
+      },
+    };
+    const extracted = extractJsonSchema(specOnlyFilters);
+    expect(extracted.type).toBe("object");
+    const res = await validateWithSchema(specOnlyFilters, { status: "open" });
+    expect(res.issues).toBeUndefined();
+  });
+
+  it("[VSIG-015] bindEntityPolicy preserves config knownPaths for closed-schema pure-core assertVisible", async () => {
+    const known = ["cardToken", "customer", "etaMin", "id", "items", "reqId", "status", "tier", "updatedAt"];
+    const configWithKnownPaths = JSON.parse(
+      JSON.stringify({
+        key: "id",
+        identity: ["customer", "tier"],
+        volatile: ["etaMin", "updatedAt"],
+        secret: ["cardToken"],
+        noise: ["reqId"],
+        keyedMaps: { items: "sku" },
+        knownPaths: known,
+      }),
+    ) as Parameters<typeof bindEntityPolicy>[1];
+    const policy = bindEntityPolicy("Order", configWithKnownPaths);
+    const ir = exportPolicyIr(policy);
+    expect(ir.isClosedSchema).toBe(true);
+    expect(ir.knownPaths.length).toBeGreaterThan(0);
+
+    const crypto = createTestCrypto(encodeUtf8("0123456789abcdef0123456789abcdef"));
+    const codec = createCodec(policy, { crypto, protocolVer: 1 });
+    const e1: EntityRecord = {
+      id: "o1",
+      customer: "alice",
+      tier: "vip",
+      status: "pending",
+      etaMin: 25,
+      updatedAt: 111,
+      cardToken: "t1",
+      reqId: "r1",
+      items: { "sku-9": { qty: 1 } },
+    };
+    const snap = codec.frame({
+      scope: "scope12345678901234567",
+      prev: null,
+      curr: { state: codec.hashState(1, [e1]), cas: "v1", entities: [e1] },
+      view: { fields: ["status"] },
+    });
+    const tok = parseToken(snap.token ?? "");
+    expect(tok.viewSig?.fieldsTag?.startsWith("f")).toBe(true);
+    expect(() => assertVisible(policy, tok.viewSig, { targetKey: "o1", requiredFields: ["status"], inWindow: () => true })).not.toThrow();
+    const err = await assertDomainErrorCode(() => {
+      assertVisible(policy, tok.viewSig, { targetKey: "o1", requiredFields: ["customer"], inWindow: () => true });
+    }, "FIELD_MASKED");
+    expect(err).toBeInstanceOf(ViewSigError);
+  });
 });
diff --git a/packages/codec/tests/cbor-hash-ring.test.ts b/packages/codec/tests/cbor-hash-ring.test.ts
--- a/packages/codec/tests/cbor-hash-ring.test.ts
+++ b/packages/codec/tests/cbor-hash-ring.test.ts
@@ -228,4 +228,37 @@ describe("CODEC-CBOR-AND-HASHING", () => {
     ring.put(PROTOCOL_VERSION, scope, state, [{ id: "ord-1" }]);
     expect(ring.get(PROTOCOL_VERSION, scope, state)).toStrictEqual([{ id: "ord-1" }]);
   });
+
+  it("[CODEC-018] sorts entity keys by UTF-8 NFC byte order and rejects NFC-equivalent duplicate entity keys", async () => {
+    const policy = bindEntityPolicy("order", { key: "id", volatile: ["etaMin"], noise: ["reqId"], secret: ["cardToken"] }, [
+      "id",
+      "status",
+      "etaMin",
+      "reqId",
+      "cardToken",
+    ]);
+    const codec = createCodec(policy, { crypto: makeTestCrypto(), protocolVer: PROTOCOL_VERSION });
+    const scope = "nfcScope00000000000001";
+    const nfc1: EntityRecord = { id: "caf\u00E9-1", status: "nfc-one", etaMin: 5, reqId: "r1", cardToken: "c1" };
+    const nfd2: EntityRecord = { id: "cafe\u0301-2", status: "nfd-two", etaMin: 5, reqId: "r2", cardToken: "c2" };
+    const sliced = codec.slice({ entities: [nfd2, nfc1], viewSig: null });
+    expect(sliced.map((e) => e["id"])).toStrictEqual(["caf\u00E9-1", "cafe\u0301-2"]);
+
+    const dupEntities: readonly EntityRecord[] = [
+      { id: "caf\u00E9", status: "nfc-entity", etaMin: 5, reqId: "r1", cardToken: "c1" },
+      { id: "cafe\u0301", status: "nfd-entity", etaMin: 5, reqId: "r2", cardToken: "c2" },
+    ];
+    await assertDomainErrorCode(() => {
+      codec.hashState(PROTOCOL_VERSION, dupEntities);
+    }, "INVALID_CBOR");
+    await assertDomainErrorCode(() => {
+      codec.frame({
+        scope,
+        prev: null,
+        curr: { state: "AAAAAAAAAAAAAAAAAAAAAA", cas: "v1", entities: dupEntities },
+        view: { fields: ["status"] },
+      });
+    }, "INVALID_CBOR");
+  });
 });
diff --git a/packages/codec/tests/diff-framer-qa.test.ts b/packages/codec/tests/diff-framer-qa.test.ts
--- a/packages/codec/tests/diff-framer-qa.test.ts
+++ b/packages/codec/tests/diff-framer-qa.test.ts
@@ -1,7 +1,7 @@
 import { describe, expect, it } from "bun:test";
-import { PROTOCOL_VERSION } from "@dyffr/contracts";
+import { type EntityRecord, PROTOCOL_VERSION } from "@dyffr/contracts";
 import { parseToken } from "@dyffr/viewsig";
-import { CodecError, createCodec } from "../src/index";
+import { CodecError, bindEntityPolicy, createCodec } from "../src/index";
 import { makeCodecCrypto, makeOrder, makeShopPolicy } from "./fixtures";
 
 function runtimeFields(value: unknown): readonly string[] {
@@ -144,4 +144,166 @@ describe("CODEC-DIFF-AND-FRAMER-QA", () => {
     expect(f2.text).toContain("- spam-* (16)");
     expect(f2.text).not.toContain("+ ord-001");
   });
+
+  it("[CODEC-019] pure field widening below 0.7x threshold emits ~ +/field delta ops instead of snapshot", () => {
+    const policy = makeShopPolicy();
+    const codec = createCodec(policy, { crypto: makeCodecCrypto(), protocolVer: PROTOCOL_VERSION });
+    const scope = "ordersScope12345678901";
+    const orders: EntityRecord[] = [
+      ...[1, 2, 3, 4].map((i) => makeOrder(`ord-00${String(i)}`, i === 1 ? "vip" : "std", "open", 25, 100)),
+      ...Array.from({ length: 16 }, (_, i) => makeOrder(`spam-${String(i + 1).padStart(2, "0")}`, "std", "open", 99, 100)),
+    ];
+    const state = codec.hashState(PROTOCOL_VERSION, orders);
+    const f1 = codec.frame({ scope, prev: null, curr: { state, cas: "v1", entities: orders }, view: { fields: ["status"] } });
+    const tok1 = parseToken(f1.token ?? "");
+    const f2 = codec.frame({
+      scope,
+      prev: { state, cas: "v1", entities: orders, viewSig: tok1.viewSig },
+      curr: { state, cas: "v1", entities: orders },
+      view: { fields: ["status", "tier"] },
+    });
+    expect(f2.kind).toBe("delta");
+    expect(f2.text).toContain('~ ord-001 +/tier "vip"');
+    expect(f2.text).not.toContain("+ ord-001");
+  });
+
+  it("[CODEC-020] volatile field in view.fields disables unchanged shortcut when CAS is unchanged and renders live values", () => {
+    const policy = makeShopPolicy();
+    const codec = createCodec(policy, { crypto: makeCodecCrypto(), protocolVer: PROTOCOL_VERSION });
+    const scope = "ordersScope12345678901";
+    const prev = [
+      makeOrder("ord-001", "vip", "open", 111, 100),
+      makeOrder("ord-002", "std", "open", 111, 100),
+      makeOrder("ord-003", "std", "open", 111, 100),
+      makeOrder("ord-004", "std", "open", 111, 100),
+    ];
+    const state = codec.hashState(PROTOCOL_VERSION, prev);
+
+    const f1 = codec.frame({
+      scope,
+      prev: null,
+      curr: { state, cas: "v1", entities: prev },
+      view: { fields: ["status", "items", "etaMin"], budget: 75 },
+    });
+    const tok1 = parseToken(f1.token ?? "");
+    const drifted = prev.map((e) => ({ ...e, etaMin: 222 }));
+    expect(
+      codec.tryFrameUnchanged({
+        scope,
+        since: tok1,
+        currState: state,
+        currCas: "v1",
+        view: { fields: ["status", "items", "etaMin"], budget: 75 },
+      }),
+    ).toBeNull();
+    const pollSameFields = codec.frame({
+      scope,
+      prev: { state, cas: "v1", entities: prev, viewSig: tok1.viewSig },
+      curr: { state, cas: "v1", entities: drifted },
+      view: { fields: ["status", "items", "etaMin"], budget: 75 },
+    });
+    expect(pollSameFields.kind).toBe("delta");
+    expect(pollSameFields.text).not.toBe("=");
+    expect(pollSameFields.text).toContain("222");
+
+    const g1 = codec.frame({
+      scope,
+      prev: null,
+      curr: { state, cas: "v1", entities: prev },
+      view: { fields: ["status", "items"], budget: 75 },
+    });
+    const liveWidened = prev.map((e) => ({ ...e, etaMin: 444 }));
+    const widened = codec.frame({
+      scope,
+      prev: { state, cas: "v1", entities: prev, viewSig: parseToken(g1.token ?? "").viewSig },
+      curr: { state, cas: "v1", entities: liveWidened },
+      view: { fields: ["status", "items", "etaMin"], budget: 75 },
+    });
+    expect(widened.text).toContain("444");
+    expect(widened.text).not.toContain("etaMin 111");
+  });
+
+  it("[CODEC-021] trailer-less delta with >=2 changed entities below 30% threshold stays delta instead of snapshot", () => {
+    const policy = makeShopPolicy();
+    const codec = createCodec(policy, { crypto: makeCodecCrypto(), protocolVer: PROTOCOL_VERSION });
+    const scope = "ordersScope12345678901";
+    const base: EntityRecord[] = [
+      ...[1, 2, 3, 4].map((i) => makeOrder(`ord-00${String(i)}`, i === 1 ? "vip" : "std", "pending", 25, 100)),
+      ...Array.from({ length: 16 }, (_, i) => makeOrder(`spam-${String(i + 1).padStart(2, "0")}`, "std", "pending", 99, 100)),
+    ];
+    const s1 = codec.hashState(PROTOCOL_VERSION, base);
+    const changed = base.map((e) => (e["id"] === "ord-002" || e["id"] === "ord-003" ? { ...e, status: "packed" } : e));
+    const s2 = codec.hashState(PROTOCOL_VERSION, changed);
+    const conflictFrame = codec.frame({
+      scope,
+      prev: { state: s1, cas: "v1", entities: base, viewSig: null },
+      curr: { state: s2, cas: "v2", entities: changed },
+      view: {},
+    });
+    expect(conflictFrame.kind).toBe("delta");
+    expect(conflictFrame.text).toContain("~ ord-002 /status:");
+    expect(conflictFrame.text).toContain("~ ord-003 /status:");
+    expect(conflictFrame.text).not.toContain("+ ord-001");
+  });
+
+  it("[CODEC-022] window entrant sorting inside prior cutKey emits '>' reveal and suppresses spurious '< N'", () => {
+    const policy = makeShopPolicy();
+    const codec = createCodec(policy, { crypto: makeCodecCrypto(), protocolVer: PROTOCOL_VERSION });
+    const scope = "ordersScope12345678901";
+    const t1: EntityRecord[] = [
+      makeOrder("ord-001", "vip", "pending", 25, 100),
+      makeOrder("ord-002", "std", "pending", 40, 100),
+      makeOrder("ord-003", "std", "pending", 35, 100),
+      makeOrder("ord-004", "vip", "pending", 18, 100),
+    ];
+    const s1 = codec.hashState(PROTOCOL_VERSION, t1);
+    const f1 = codec.frame({
+      scope,
+      prev: null,
+      curr: { state: s1, cas: "v1", entities: t1 },
+      view: { fields: ["status", "ship", "items"], budget: 75 },
+    });
+    expect(f1.sliceEntities.map((e) => e["id"])).toStrictEqual(["ord-001", "ord-004"]);
+    const tok1 = parseToken(f1.token ?? "");
+    expect(tok1.viewSig?.cutKey).toBe("ord-004");
+
+    const t2 = t1.filter((e) => e["id"] !== "ord-004");
+    const s2 = codec.hashState(PROTOCOL_VERSION, t2);
+    const f2 = codec.frame({
+      scope,
+      prev: { state: s1, cas: "v1", entities: t1, viewSig: tok1.viewSig },
+      curr: { state: s2, cas: "v2", entities: t2 },
+      view: { fields: ["status", "ship", "items"], budget: 75 },
+    });
+    expect(f2.kind).toBe("delta");
+    expect(f2.text).toContain("- ord-004");
+    expect(f2.text).toMatch(/^> ord-002 /m);
+    expect(f2.text).not.toMatch(/^< /m);
+  });
+
+  it("[CODEC-023] open-schema d<Fields4> widened slice emits =:<NewCAS> without false displacement after priority shift", () => {
+    const openPolicy = bindEntityPolicy("Task", {
+      key: "id",
+      identity: ["worker", "shift"],
+      volatile: ["etaMin", "updatedAt"],
+      secret: ["pin"],
+      noise: ["reqId"],
+      keyedMaps: { loads: "pallet" },
+      priorityRanks: [{ path: "shift", map: { night: 0, day: 1 }, defaultRank: 2 }],
+    });
+    const codec = createCodec(openPolicy, { crypto: makeCodecCrypto(), protocolVer: PROTOCOL_VERSION });
+    const scope = "tasksScope123456789012";
+    const mkTask = (id: string, shift: "night" | "day", updatedAt: string): EntityRecord => ({
+      id,
+      worker: `w-${id}`,
+      shift,
+      status: "pending",
+      site: { bay: `bay-padding-${id}-0001`, note: "" },
+      loads: { [`plt-${id}`]: { qty: 1, weight: 50 } },
+      etaMin: 25,
+      updatedAt,
+      pin: `pin-${id}`,
+      reqId: `req-${id}`,
+    });
+    const t1: EntityRecord[] = [
+      mkTask("tsk-001", "night", "t1"),
+      mkTask("tsk-002", "day", "t1"),
+      mkTask("tsk-003", "day", "t1"),
+      mkTask("tsk-004", "day", "t1"),
+      ...Array.from({ length: 16 }, (_, i) => mkTask(`bulk-${String(i + 1).padStart(2, "0")}`, "day", "t1")),
+    ];
+    const view = { fields: ["status", "site", "loads", "etaMin"], budget: 75 };
+    const s1 = codec.hashState(PROTOCOL_VERSION, t1);
+    const f1 = codec.frame({ scope, prev: null, curr: { state: s1, cas: "v1", entities: t1 }, view });
+    const t2: EntityRecord[] = [
+      mkTask("tsk-001", "night", "t1"),
+      mkTask("tsk-002", "day", "t1"),
+      mkTask("tsk-003", "day", "t1"),
+      mkTask("tsk-004", "night", "t1"),
+    ];
+    const s2 = codec.hashState(PROTOCOL_VERSION, t2);
+    const f2 = codec.frame({
+      scope,
+      prev: { state: s1, cas: "v1", entities: t1, viewSig: parseToken(f1.token ?? "").viewSig },
+      curr: { state: s2, cas: "v2", entities: t2 },
+      view,
+    });
+    const tok2 = parseToken(f2.token ?? "");
+    expect(tok2.viewSig?.fieldsTag?.startsWith("d")).toBe(true);
+    const t3 = t2.map((e) => (e["id"] === "tsk-001" ? { ...e, updatedAt: "t2" } : e));
+    const f3 = codec.frame({
+      scope,
+      prev: { state: s2, cas: "v2", entities: t2, viewSig: tok2.viewSig },
+      curr: { state: s2, cas: "v3", entities: t3 },
+      view,
+    });
+    expect(f3.kind).toBe("unchanged");
+    expect(f3.text).toBe("=:v3");
+    expect(f3.text).not.toMatch(/^< /m);
+  });
 });
diff --git a/packages/gate/tests/gate.test.ts b/packages/gate/tests/gate.test.ts
--- a/packages/gate/tests/gate.test.ts
+++ b/packages/gate/tests/gate.test.ts
@@ -144,4 +144,50 @@ describe("@dyffr/gate waiter", () => {
       for (const outcome of settled) expect(outcome.status).toBe("fulfilled");
     });
   });
+
+  test("[GATE-005] distinct scopes with colliding sanitized characters do not share flock waiter slots", async () => {
+    const policy = bindEntityPolicy("O", { key: "id", secret: ["items.*.token"] });
+    await withTempDir(async (lockDir) => {
+      const releases: Array<() => void> = [];
+      const holders = Array.from({ length: 8 }, () => {
+        let release!: () => void;
+        const held = new Promise<void>((resolveHold) => {
+          release = resolveHold;
+        });
+        releases.push(release);
+        return waitForGate(
+          {
+            scope: "orders/eu",
+            expr: "ok == true",
+            timeoutMs: 5000,
+            policy,
+            crypto: { hmac: () => "hmac:x" },
+            poll: async () => {
+              await held;
+              return { cas: "v1", entities: [{ id: "1", ok: true }] };
+            },
+          },
+          { lockDir, maxConcurrentWaiters: 8, minBackoffMs: 5 },
+        );
+      });
+
+      for (const distinctScope of ["orders_eu", "orders*eu"] as const) {
+        const res = await waitForGate(
+          {
+            scope: distinctScope,
+            expr: "ok == true",
+            timeoutMs: 200,
+            policy,
+            crypto: { hmac: () => "hmac:x" },
+            poll: async () => ({ cas: "v1", entities: [{ id: "1", ok: true }] }),
+          },
+          { lockDir, maxConcurrentWaiters: 8, minBackoffMs: 5 },
+        );
+        expect(res.satisfied).toBe(true);
+      }
+
+      for (const release of releases) release();
+      await Promise.allSettled(holders);
+    });
+  });
 });
diff --git a/packages/store/tests/store-intent-qa.test.ts b/packages/store/tests/store-intent-qa.test.ts
--- a/packages/store/tests/store-intent-qa.test.ts
+++ b/packages/store/tests/store-intent-qa.test.ts
@@ -1,7 +1,7 @@
 import { describe, expect, it } from "bun:test";
 import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
 import { join } from "node:path";
-import { type IntentRecord, PROTOCOL_VERSION } from "@dyffr/contracts";
+import { DYFR_MAGIC, type IntentRecord, PROTOCOL_VERSION, decodeUtf8 } from "@dyffr/contracts";
 import { assertDomainErrorCode, withTempDir } from "../../../scripts/test-invariants";
 import { createFsStore, resolveCacheRoot } from "../src/index";
 
@@ -79,4 +79,23 @@ describe("STORE-INTENT-VERIFY-ON-READ-QA", () => {
       expect(freshForeign?.opId).toBe("op-foreign");
     });
   });
+
+  it("[STORE-007] intent .bin header magic matches spec-documented DYFR (conflicts with DYFI until spec or code aligns)", async () => {
+    await withTempDir(async (tmp) => {
+      const cacheDir = join(tmp, "cache");
+      const stateDir = join(tmp, "state");
+      const bundle = createFsStore({ binName: "dyffr-intent-magic", cacheDir, stateDir });
+      if (bundle.intents === null) throw new TypeError("intents required");
+      const scope = "scopeMagic000000000001";
+      await bundle.intents.putIntentPending({
+        protocolVer: PROTOCOL_VERSION,
+        scope,
+        opId: "op-magic",
+        status: "PENDING",
+        expectedCas: "v1",
+        leaseExpiresAtMs: Date.now() + 10_000,
+      });
+      const raw = new Uint8Array(readFileSync(join(resolveCacheRoot("dyffr-intent-magic", cacheDir), "intents", "1", scope, "op-magic.bin")));
+      expect(decodeUtf8(raw.subarray(0, 4))).toBe(DYFR_MAGIC);
+    });
+  });
 });
```

Say **`next`** when ready for **Part 2/4** (`cli` & `mcp`).


**Part 2/4 (`@dyffr/cli` & `@dyffr/mcp` patches)**

### Findings caught by this part
- `pkg-cli-tty-ansi-never-emitted` (`cli.test.ts` `[CLI-002]` + `[CLI-006]`)
- `progress-fd-huge-oom-sigkill` (`cli.test.ts` `[CLI-004]`)
- `nonpositive-qty-accepted` (`cli.test.ts` `[CLI-005]`)
- `json-render-secret-hmac-not-masked` (`cli.test.ts` `[CLI-005]`)
- `mcp-guard-conflict-content-not-frame` (`mapper.test.ts` fix + `mcp.e2e.test.ts` `[MCP-013]`)
- `mcp-sync-plan-timeout-type-validation-gap` (`mapper.test.ts` `[MCP-008]`)
- `mcp-diagnostics-message-stderr-only` (`rpc-http.test.ts` `[MCP-009]` + `stdio.test.ts` `[MCP-009]`)
- `mcp-jsonrpc-id-type-lenient` (`rpc-http.test.ts` `[MCP-010]` + `stdio.test.ts` `[MCP-010]`)
- `mcp-jsonrpc-id-echo-precision-loss` (`rpc-http.test.ts` `[MCP-011]` + `stdio.test.ts` `[MCP-011]`)
- `mcp-proto-key-parse-error` (`rpc-http.test.ts` `[MCP-012]` + `stdio.test.ts` `[MCP-012]`; note `contracts.test.ts` line 179 currently locks `parseJsonValue('{"__proto__":{}}') === null`, which drives the `-32700` bug in MCP's parser)
- `df-mcp-uncaught-driver-store-500` (`mcp.e2e.test.ts` `[MCP-005]` real `dyffr.app` + throwing `fetch`/`store` over `serveMcp` HTTP)

---

### Part 2/4 Diff Patch

Save as `/tmp/part2.patch` and apply with `git apply /tmp/part2.patch`:

```diff
diff --git a/packages/cli/tests/cli.test.ts b/packages/cli/tests/cli.test.ts
--- a/packages/cli/tests/cli.test.ts
+++ b/packages/cli/tests/cli.test.ts
@@ -191,6 +191,7 @@ describe("CLI-TRANSPORT-AND-TTY", () => {
       expect(ptyRes.stdout).toContain("ord-001");
       expect(ptyRes.stdout).toContain("\r\n");
       expect(ptyRes.stdout).not.toContain("ord-001 status=open");
+      expect(ptyRes.stdout).toContain("\u001b[");
     });
   });
 
@@ -275,6 +276,17 @@ describe("CLI-TRANSPORT-AND-TTY", () => {
         expect(bad.stdout.trim()).toBe("");
         assertErrorPayload(bad.stderr, "INVALID_FLAG");
       }
+
+      for (const hugeFd of ["2147483647", "999999999999"] as const) {
+        const huge = await spawnCliWithOptions(
+          ["bun", "run", runnerPath, "fail", "--mode", "RESOLVED", "--until", "etaMin <= 15", "--progress-fd", hugeFd],
+          { timeoutMs: 3000 },
+        );
+        expect(huge.exitCode).toBe(1);
+        expect(huge.stdout.trim()).toBe("");
+        assertErrorPayload(huge.stderr, "INVALID_FLAG");
+      }
     });
   });
 
@@ -351,4 +363,56 @@ describe("CLI-TRANSPORT-AND-TTY", () => {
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
+          [
+            "bun",
+            "run",
+            shopEntry,
+            "updateOrder",
+            "--id",
+            "ord-001",
+            "--add-sku",
+            "sku-7",
+            "--qty",
+            badQty,
+            "--if-state",
+            parsed.token,
+            "--op-id",
+            `op-qty-${badQty}`,
+          ],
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
+      const app = makeCapApp({ baseline: true, merkle: true, wal: true, gate: true });
+      const code = await serveCli(app, { argv: ["orders"], isTty: true });
+      expect(code).toBe(0);
+    } finally {
+      process.stdout.write = origWrite;
+    }
+    expect(chunks.join("")).toContain("\u001b[");
+  });
 });
diff --git a/packages/mcp/tests/mapper.test.ts b/packages/mcp/tests/mapper.test.ts
--- a/packages/mcp/tests/mapper.test.ts
+++ b/packages/mcp/tests/mapper.test.ts
@@ -22,8 +22,14 @@ describe("@dyffr/mcp mapping and schema", () => {
     expect(conflictMapped._meta?.retryable).toBe(false);
     expect(conflictMapped._meta?.trace_id).toBe("tr-1");
     expect(conflictMapped.content[0]?.text).toBe("@conflict");
-    const conflictNoFrame = mapOutcomeToMcp({ outcome: "CONFLICT", exitCode: 4, error: { code: "X", retryable: true, trace_id: "tr-2" } });
-    expect(conflictNoFrame.content[0]?.text).toContain('"retryable":true');
+    const guardConflict = mapOutcomeToMcp({
+      outcome: "CONFLICT",
+      exitCode: 4,
+      error: { code: "HIDDEN_TARGET", retryable: true, trace_id: "tr-2", hint: "target ord-003 outside ViewSig window" },
+    });
+    expect(guardConflict.isError).toBe(true);
+    expect(guardConflict._meta?.outcome).toBe("CONFLICT");
+    expect((guardConflict.content[0]?.text ?? "").trimStart().startsWith("{")).toBe(false);
     const gateTimeout = mapOutcomeToMcp({
       outcome: "GATE_TIMEOUT",
       exitCode: 5,
@@ -144,4 +150,27 @@ describe("@dyffr/mcp mapping and schema", () => {
     expect(syncSchema?.properties?.["fields"] !== undefined).toBe(true);
     expect(syncSchema?.properties?.["if_state"] !== undefined).toBe(true);
   });
+
+  test("[MCP-008] rejects non-boolean _sync.plan and numeric _sync.timeout per advertised schema", async () => {
+    const app = createShopApp();
+    for (const badPlan of ["yes", "true", 1, "", null] as const) {
+      const raw = JSON.parse(JSON.stringify({ id: "ord-001", status: "packed", _sync: { plan: badPlan } })) as Record<string, unknown>;
+      await assertDomainErrorCode(() => {
+        extractSyncArgs(raw, app.capabilities, "mutate");
+      }, "INVALID_SYNC_ARG");
+    }
+    await assertDomainErrorCode(() => {
+      const raw = JSON.parse(JSON.stringify({ id: "ord-001", _sync: { until: "etaMin <= 0", timeout: 2.5 } })) as Record<
+        string,
+        unknown
+      >;
+      extractSyncArgs(raw, app.capabilities, "mutate");
+    }, "INVALID_SYNC_ARG");
+    const valid = extractSyncArgs(
+      { id: "ord-001", _sync: { plan: true, until: "etaMin <= 0", timeout: "2s" } },
+      app.capabilities,
+      "mutate",
+    );
+    expect(valid.sync.plan).toBe(true);
+    expect(valid.sync.timeoutMs).toBe(2000);
+  });
 });
diff --git a/packages/mcp/tests/rpc-http.test.ts b/packages/mcp/tests/rpc-http.test.ts
--- a/packages/mcp/tests/rpc-http.test.ts
+++ b/packages/mcp/tests/rpc-http.test.ts
@@ -246,4 +246,105 @@ describe("@dyffr/mcp rpc core and http transport", () => {
       await handle.stop();
     }
   });
+
+  test("[MCP-009] emits notifications/message diagnostics in-band over RPC notify callback and HTTP SSE", async () => {
+    const notified: object[] = [];
+    const failing = fakeApp(async () => {
+      throw new DyffrDomainError("ToolError", "INVALID_ARGS", "bad input", { retryable: false });
+    });
+    await executeToolCallRpcCore(failing, { name: "echo", args: {}, progressToken: undefined }, deps, undefined, undefined, (payload) => {
+      notified.push(payload);
+    });
+    expect(notified.some((p) => (p as { method?: string }).method === "notifications/message")).toBe(true);
+
+    const handle = await serveMcpHttp(failing, { port: 0 });
+    try {
+      const res = await fetch(handle.url, {
+        method: "POST",
+        headers: { "content-type": "application/json", accept: "text/event-stream" },
+        body: JSON.stringify({ jsonrpc: "2.0", id: 11, method: "tools/call", params: { name: "echo", arguments: {} } }),
+      });
+      const sse = await res.text();
+      expect(sse).toContain("notifications/message");
+    } finally {
+      await handle.stop();
+    }
+  });
+
+  test("[MCP-010] rejects non-primitive JSON-RPC id and primitive params with -32600 Invalid Request", async () => {
+    let invoked = 0;
+    const handle = await serveMcpHttp(
+      fakeApp(async () => {
+        invoked += 1;
+        return okResult;
+      }),
+      { port: 0 },
+    );
+    try {
+      for (const payload of [
+        '{"jsonrpc":"2.0","id":{"x":1},"method":"tools/list"}',
+        '{"jsonrpc":"2.0","id":[1],"method":"tools/list"}',
+        '{"jsonrpc":"2.0","id":true,"method":"tools/list"}',
+        '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":"x"}',
+      ] as const) {
+        const res = await postRaw(handle.url, payload);
+        expect(res.wire.error?.code).toBe(-32600);
+        expect(res.wire.result).toBe(undefined);
+      }
+      expect(invoked).toBe(0);
+    } finally {
+      await handle.stop();
+    }
+  });
+
+  test("[MCP-011] echoes >53-bit integer JSON-RPC ids without IEEE-754 precision loss", async () => {
+    const handle = await serveMcpHttp(fakeApp(async () => okResult), { port: 0 });
+    try {
+      const bigId = "123456789012345678901234567890";
+      const res = await fetch(handle.url, {
+        method: "POST",
+        headers: { "content-type": "application/json" },
+        body: `{"jsonrpc":"2.0","id":${bigId},"method":"tools/list"}`,
+      });
+      const raw = await res.text();
+      expect(raw).toContain(`"id":${bigId}`);
+      expect(raw).not.toContain("e+");
+    } finally {
+      await handle.stop();
+    }
+  });
+
+  test("[MCP-012] handles valid JSON containing __proto__ or constructor keys without -32700 or id:null", async () => {
+    const handle = await serveMcpHttp(fakeApp(async () => okResult), { port: 0 });
+    try {
+      const protoBody =
+        '{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"echo","arguments":{"_sync":{"__proto__":{"polluted":true}}}}}';
+      const r1 = await postRaw(handle.url, protoBody);
+      expect(r1.wire.id).toBe(9);
+      expect(r1.wire.error?.code).not.toBe(-32700);
+
+      const ctorBody =
+        '{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"echo","arguments":{"_sync":{"constructor":{"x":1}}}}}';
+      const r2 = await postRaw(handle.url, ctorBody);
+      expect(r2.wire.id).toBe(10);
+      expect(r2.wire.error?.code).not.toBe(-32700);
+    } finally {
+      await handle.stop();
+    }
+  });
 });
diff --git a/packages/mcp/tests/stdio.test.ts b/packages/mcp/tests/stdio.test.ts
--- a/packages/mcp/tests/stdio.test.ts
+++ b/packages/mcp/tests/stdio.test.ts
@@ -187,4 +187,56 @@ describe("@dyffr/mcp stdio transport", () => {
       }
     });
   });
+
+  test("[MCP-009] [MCP-010] [MCP-011] [MCP-012] stdio enforces diagnostics, id types, >53-bit ids, and __proto__ keys", async () => {
+    await withTempDir(async (dir) => {
+      const storeOpts = { cacheDir: join(dir, "cache"), stateDir: join(dir, "state") };
+      const script = `
+        import { createShopApp } from "${import.meta.dir}/../../../examples/shop/src/shop.wire";
+        import { serveMcpStdio } from "${import.meta.dir}/../src/index";
+        await serveMcpStdio(createShopApp(${JSON.stringify(storeOpts)}), {});
+      `;
+      const proc = Bun.spawn(["bun", "-e", script], { stdout: "pipe", stdin: "pipe", stderr: "pipe" });
+      const reader = proc.stdout.getReader();
+      const writeRaw = (raw: string): void => {
+        void proc.stdin.write(`${raw}\n`);
+        void proc.stdin.flush();
+      };
+      const stdioLines: string[] = [];
+      const timer = setTimeout(() => proc.kill(), 8000);
+      try {
+        writeRaw('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}');
+        writeRaw('{"jsonrpc":"2.0","method":"notifications/initialized"}');
+        writeRaw('{"jsonrpc":"2.0","id":123456789012345678901234567890,"method":"tools/list"}');
+        writeRaw('{"jsonrpc":"2.0","id":{"x":1},"method":"tools/list"}');
+        writeRaw(
+          '{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"orders","arguments":{"_sync":{"__proto__":{"polluted":true}}}}}',
+        );
+        writeRaw('{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"orders","arguments":{"_sync":{"bogus_key":1}}}}');
+        writeRaw('{"jsonrpc":"2.0","id":99,"method":"ping"}');
+        while (true) {
+          const chunk = await reader.read();
+          if (chunk.done) break;
+          for (const line of new TextDecoder().decode(chunk.value).split("\n")) {
+            if (line.trim().length > 0) stdioLines.push(line);
+          }
+          if (stdioLines.some((l) => l.includes('"id":99'))) break;
+        }
+      } finally {
+        clearTimeout(timer);
+        proc.kill();
+        await proc.exited;
+      }
+
+      expect(stdioLines.some((l) => l.includes('"id":123456789012345678901234567890'))).toBe(true);
+      const badIdResp = stdioLines
+        .map((l) => JSON.parse(l) as { id?: unknown; error?: { code?: number } })
+        .find((m) => typeof m.id === "object" && m.id !== null);
+      expect(badIdResp?.error?.code).toBe(-32600);
+      const protoLine = stdioLines.find((l) => l.includes('"id":9'));
+      expect(protoLine !== undefined && !protoLine.includes("-32700")).toBe(true);
+      expect(stdioLines.some((l) => l.includes("notifications/message"))).toBe(true);
+    });
+  });
 });
diff --git a/packages/mcp/tests/mcp.e2e.test.ts b/packages/mcp/tests/mcp.e2e.test.ts
--- a/packages/mcp/tests/mcp.e2e.test.ts
+++ b/packages/mcp/tests/mcp.e2e.test.ts
@@ -1,7 +1,11 @@
 import { describe, expect, test } from "bun:test";
 import { join } from "node:path";
+import { type EntityRecord, type JsonObject, PROTOCOL_VERSION, type StoreBundle } from "@dyffr/contracts";
 import { createShopApp } from "../../../examples/shop/src/shop.wire";
 import { assertOracleParity, withEnv, withTempDir } from "../../../scripts/test-invariants";
+import { bindEntityPolicy } from "../../codec/src/index";
+import { dyffr } from "../../sdk/src/index";
+import { createMemoryStore } from "../../store/src/index";
 import { createMcpClientProxy, serveMcp } from "../src/index";
 
 type McpCallResult = Awaited<ReturnType<ReturnType<typeof createMcpClientProxy>["call"]>>;
@@ -159,4 +163,68 @@ describe("@dyffr/mcp", () => {
       });
     });
   });
+
+  test("[MCP-005] serveMcp HTTP returns JSON-RPC ERROR (never HTTP 500 HTML) when driver fetch or store adapter throws", async () => {
+    const Policy = bindEntityPolicy<EntityRecord>("Item", { key: "id" }, ["id", "status"]);
+    const emptyFilters = { type: "object" as const, properties: {}, decode: (v: JsonObject) => ({ value: v }) };
+    const badStore: StoreBundle = {
+      ...createMemoryStore(),
+      baselines: {
+        getBaseline: async () => {
+          throw new Error("redis down");
+        },
+        putBaseline: async () => {
+          throw new Error("s3 down");
+        },
+        getScopeMeta: async () => {
+          throw new Error("redis down");
+        },
+        putScopeMeta: async () => {
+          throw new Error("s3 down");
+        },
+      },
+    };
+    const fetchThrowApp = dyffr
+      .app({ name: "err-http-fetch", version: PROTOCOL_VERSION, store: createMemoryStore() })
+      .authz(async () => ({ principal: "p", scope: "s" }))
+      .entity(Policy)
+      .query("items", {
+        filters: emptyFilters,
+        fetch: async () => {
+          throw new Error("backend list failed: 503");
+        },
+      });
+    const storeThrowApp = dyffr
+      .app({ name: "err-http-store", version: PROTOCOL_VERSION, store: badStore })
+      .authz(async () => ({ principal: "p", scope: "s" }))
+      .entity(Policy)
+      .query("items", {
+        filters: emptyFilters,
+        fetch: async () => ({ entities: [{ id: "i-1", status: "open" }], cas: "v1" }),
+      });
+
+    for (const app of [fetchThrowApp, storeThrowApp] as const) {
+      const handle = await serveMcp(app, { transport: "http", port: 0 });
+      if (handle === undefined) throw new TypeError("failed to start MCP HTTP handle");
+      try {
+        const res = await fetch(handle.url, {
+          method: "POST",
+          headers: { "content-type": "application/json", accept: "application/json" },
+          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "items", arguments: {} } }),
+        });
+        expect(res.status).toBe(200);
+        expect(res.headers.get("content-type")).toContain("application/json");
+        const wire = (await res.json()) as { result?: McpCallResult };
+        expect(wire.result?.isError).toBe(true);
+        expect(wire.result?._meta?.outcome).toBe("ERROR");
+      } finally {
+        await handle.stop();
+      }
+    }
+  });
+
+  test("[MCP-013] pre-flight ViewSig guard CONFLICT over MCP does not return a raw JSON error payload in content", async () => {
+    await withTempDir(async (dir) => {
+      const handle = await serveMcp(createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") }), {
+        transport: "http",
+        port: 0,
+      });
+      if (handle === undefined) throw new TypeError("failed to start MCP HTTP handle");
+      try {
+        const read = await callMcpTool(handle.url, "orders", { _sync: { budget: 100 } });
+        const tok = (read.content[0]?.text.split("\n")[0] ?? "").slice(1);
+        const hidden = await callMcpTool(handle.url, "updateOrder", {
+          id: "ord-003",
+          status: "packed",
+          _sync: { if_state: tok, op_id: "op-guard-e2e" },
+        });
+        expect(hidden.isError).toBe(true);
+        expect(hidden._meta?.outcome).toBe("CONFLICT");
+        expect((hidden.content[0]?.text ?? "").trimStart().startsWith("{")).toBe(false);
+      } finally {
+        await handle.stop();
+      }
+    });
+  });
 });
```

Say **`next`** for **Part 3/4** (`@dyffr/sdk` unit, pipeline, hooks, and example tests).



**Part 3/4 (`@dyffr/sdk` gate, mutate, query, factory, hooks, and sqlite-example tests)**

### Findings caught by this part
- `gate-timeout-digest-unanchored-snapshot-regression` (`gate-intent.test.ts` `[GATE-006]`)
- `gate-timeout-frame-ignores-fieldmask` (`gate-intent.test.ts` `[GATE-007]`)
- `gauntlet-turn5-ambiguous-unreachable-gate-timeout` (`gate-intent.test.ts` `[GATE-008]` doc-vs-code contradiction check against `docs/dyffr.landing-copy.md`)
- `demo-driver-cas-conflict-ambiguous-exit6` (`mutate-execute.test.ts` `[WAL-007]`)
- `mutate-viewsig-full-snapshot-bloat` (`mutate-execute.test.ts` `[SDK-004]`)
- `demo-window-guard-priority-blind` (`mutate-pipeline.test.ts` `[VSIG-016]`)
- `conflict-divergence-frame-viewsig-window-leak` (`mutate-pipeline.test.ts` `[VSIG-017]`)
- `sdk-plan-preview-no-transition-lines` (`mutate-pipeline.test.ts` `[SDK-005]`)
- `sdk-invoke-fields-nonarray-uncaught-throw` (`query-pipeline.test.ts` `[SDK-006]`)
- `rp-after-cutkey-encoding-page-overlap` (`query-pipeline.test.ts` `[VSIG-014]`)
- `pkg-standardschema-jsonschema-required` (`sdk-factory.test.ts` `[SDK-007]`)
- `volatile-slice-stale-baseline-cas-unchanged` (`engine-hooks.test.ts` `[SDK-008]`)
- `window-delta-stale-upstream` (`engine-hooks.test.ts` `[SDK-009]`)
- `demo-volatile-rotation-false-displacement` (`engine-hooks.test.ts` `[SDK-010]`)
- `stateful-dfields4-uninvertible-mutation-block` (`examples-edges.test.ts` fix inverted `UNKNOWN_FIELDS_DIGEST` assertion)

---

### Part 3/4 Diff Patch

Save as `/tmp/part3.patch` and apply with `git apply /tmp/part3.patch`:

```diff
diff --git a/packages/sdk/tests/gate-intent.test.ts b/packages/sdk/tests/gate-intent.test.ts
--- a/packages/sdk/tests/gate-intent.test.ts
+++ b/packages/sdk/tests/gate-intent.test.ts
@@ -1,4 +1,6 @@
 import { describe, expect, test } from "bun:test";
+import { existsSync, readFileSync } from "node:fs";
+import { join } from "node:path";
 import { bindEntityPolicy } from "@dyffr/codec";
 import {
   type AuthzIdentity,
@@ -9,6 +11,7 @@ import {
   type StandardSchemaResult,
   type TransportApp,
 } from "@dyffr/contracts";
+import { parseToken } from "@dyffr/viewsig";
 import { type DriverFetchResult, dyffr } from "../src/index";
 
 const TaskPolicy = bindEntityPolicy<EntityRecord>("Task", { key: "id", volatile: ["updatedAt"] }, ["id", "etaMin", "status", "updatedAt"]);
@@ -98,4 +101,60 @@ describe("sdk gate-then-intent composition", () => {
     expect(timedOut.outcome).toBe("GATE_TIMEOUT");
     expect(timedOut.exitCode).toBe(5);
     expect(gate.commitCount()).toBe(0);
   });
+
+  test("[GATE-006] GATE_TIMEOUT frame emits anchored canonical StateDigest usable for subsequent delta --since", async () => {
+    const gate = buildGateApp();
+    const base = await gate.app.invoke({ command: "tasks", args: {}, sync: { format: "compact" }, traceId: "gate-anchor-base" });
+    const realTok = base.frame?.token ?? "";
+    const timedOut = await gate.app.invoke({
+      command: "bumpTask",
+      args: { id: "t-1" },
+      sync: { until: "etaMin <= 5", timeoutMs: 30, ifState: realTok, opId: "op-gate-anchor", format: "compact" },
+      traceId: "gate-anchor-to",
+    });
+    expect(timedOut.outcome).toBe("GATE_TIMEOUT");
+    const gtTok = timedOut.frame?.token ?? "";
+    expect(parseToken(gtTok).state).toBe(parseToken(realTok).state);
+
+    gate.setLive({ entities: TASK_ETA_MOVED, cas: "v4" });
+    const afterChange = await gate.app.invoke({
+      command: "tasks",
+      args: {},
+      sync: { since: gtTok, format: "compact" },
+      traceId: "gate-anchor-next",
+    });
+    expect(afterChange.exitCode).toBe(0);
+    expect(afterChange.frame?.kind).toBe("delta");
+    expect(afterChange.frame?.text ?? "").toContain("~ t-1 /etaMin: 20→12");
+  });
+
+  test("[GATE-007] GATE_TIMEOUT latest-observed frame preserves ViewSig field mask without leaking masked attributes", async () => {
+    const gate = buildGateApp();
+    const masked = await gate.app.invoke({
+      command: "tasks",
+      args: {},
+      sync: { fields: ["status"], format: "compact" },
+      traceId: "gate-mask-base",
+    });
+    const maskedTok = masked.frame?.token ?? "";
+    const timedOut = await gate.app.invoke({
+      command: "bumpTask",
+      args: { id: "t-1" },
+      sync: { until: "etaMin <= 5", timeoutMs: 30, ifState: maskedTok, opId: "op-gate-mask", format: "compact" },
+      traceId: "gate-mask-to",
+    });
+    expect(timedOut.outcome).toBe("GATE_TIMEOUT");
+    expect(timedOut.frame?.text ?? "").not.toContain("etaMin=");
+    expect(parseToken(timedOut.frame?.token ?? "").viewSig?.fieldsTag).toBe(parseToken(maskedTok).viewSig?.fieldsTag);
+  });
+
+  test("[GATE-008] docs/dyffr.landing-copy.md Turn 5b aligns with pre-commit gate-before-intent semantics", () => {
+    const docPath = join(import.meta.dir, "../../../docs/dyffr.landing-copy.md");
+    expect(existsSync(docPath)).toBe(true);
+    const copy = readFileSync(docPath, "utf8");
+    const turn5bBlock = copy.slice(copy.indexOf("# 5b."), copy.indexOf("# 5c."));
+    expect(turn5bBlock).not.toContain("AMBIGUOUS_COMMIT");
+    expect(turn5bBlock).not.toContain("?! op-9");
+  });
 });
diff --git a/packages/sdk/tests/mutate-execute.test.ts b/packages/sdk/tests/mutate-execute.test.ts
--- a/packages/sdk/tests/mutate-execute.test.ts
+++ b/packages/sdk/tests/mutate-execute.test.ts
@@ -4,12 +4,14 @@ import {
   type AxisFlags,
   DyffrDomainError,
   type EntityRecord,
   type JsonObject,
   type JsonSchemaSpec,
   type MutateOutcome,
   PROTOCOL_VERSION,
   type StandardSchemaResult,
   type StoreBundle,
+  ViewSigError,
   type TransportInvocationInput,
   encodeBase64Url,
   encodeUtf8,
 } from "@dyffr/contracts";
 import { createMemoryStore } from "@dyffr/store";
+import { parseToken } from "@dyffr/viewsig";
 import { executeCommittedMutate } from "../src/mutate-execute.core";
 import type { DriverFetchResult, MutateExecuteEnv, MutateHandlerDef, PipelineContext, RegisteredQueryAccessor } from "../src/sdk.types";
@@ -232,4 +234,76 @@ describe("sdk WAL-backed mutate execution", () => {
     expect(res.error?.hint ?? "").toBe("reconcile or cold read");
     expect(res.error?.retryable).toBe(false);
   });
+
+  test("[WAL-007] driver-thrown CAS_CONFLICT maps to ABORTED intent and retryable exit-4 CONFLICT instead of AMBIGUOUS_COMMIT", async () => {
+    const throwCases = [
+      [
+        "op-drv-cas-vsig",
+        () => {
+          throw new ViewSigError("CAS_CONFLICT", "cas mismatch", { details: { expected: "v1", actual: "v2" } });
+        },
+      ],
+      [
+        "op-drv-cas-err",
+        () => {
+          const err = new Error("cas") as Error & { code: string; actual: string };
+          err.code = "CAS_CONFLICT";
+          err.actual = "v2";
+          throw err;
+        },
+      ],
+    ] as const;
+    for (const [opId, runFn] of throwCases) {
+      const f = makeEnv(runFn, { caps: walCaps, sync: { opId } });
+      const res = await executeCommittedMutate(f.env);
+      expect(res.outcome).toBe("CONFLICT");
+      expect(res.exitCode).toBe(4);
+      expect(res.error?.code).toBe("CAS_CONFLICT");
+      expect(res.error?.retryable).toBe(true);
+      const rec = await f.store.intents?.getIntent(PROTOCOL_VERSION, "gscope", opId);
+      expect(rec?.status).toBe("ABORTED");
+    }
+  });
+
+  test("[SDK-004] post-commit frame with ViewSig baseline emits bounded delta without full snapshot bloat", async () => {
+    const prevEntities = [GADGET_A, GADGET_B];
+    const s1 = gadgetCodec.hashState(PROTOCOL_VERSION, prevEntities);
+    const framedPrev = gadgetCodec.frame({
+      scope: "gscope",
+      prev: null,
+      curr: { state: s1, cas: "v1", entities: prevEntities },
+      view: { fields: ["zone"], budget: 1 },
+    });
+    const tok = parseToken(framedPrev.token ?? "");
+    const nextA = { ...GADGET_A, zone: "south", rev: "r2" };
+    const f = makeEnv(async () => commit("v2", [nextA, GADGET_B]), { sync: { ifState: framedPrev.token ?? "" } });
+    const prevEntry = { protocolVer: PROTOCOL_VERSION, scope: "gscope", stateDigest: s1, cas: "v1", entities: prevEntities };
+    await f.store.baselines.putBaseline(prevEntry);
+    await f.store.baselines.putScopeMeta(PROTOCOL_VERSION, "gscope", {
+      scope: "gscope",
+      command: "putGadget",
+      canonical_filters: {},
+      authz_identity: "auth-g",
+      schema_hash: gadgetCodec.schemaHash,
+      known_fields: tok.viewSig?.fieldsTag?.startsWith("d") ? { [tok.viewSig.fieldsTag.slice(1)]: ["zone"] } : {},
+    });
+    const res = await executeCommittedMutate({
+      ...f.env,
+      ifTok: tok,
+      prevEntry,
+    });
+    expect(res.outcome).toBe("OK");
+    expect(res.frame?.kind).toBe("delta");
+    expect(res.frame?.text ?? "").toContain("~ g-1 /zone:");
+    expect(res.frame?.text ?? "").not.toContain("+ g-2");
+  });
 });
diff --git a/packages/sdk/tests/mutate-pipeline.test.ts b/packages/sdk/tests/mutate-pipeline.test.ts
--- a/packages/sdk/tests/mutate-pipeline.test.ts
+++ b/packages/sdk/tests/mutate-pipeline.test.ts
@@ -12,7 +12,7 @@ import {
   encodeBase64Url,
   encodeUtf8,
 } from "@dyffr/contracts";
-import { parseToken } from "@dyffr/viewsig";
+import { formatToken, parseToken } from "@dyffr/viewsig";
 import { withTempDir } from "../../../scripts/test-invariants";
 import {
   assertTokenScope,
@@ -317,4 +317,84 @@ describe("sdk mutate request resolution", () => {
     expect(conflict?.error?.code).toBe("SCOPE_MISMATCH");
     expect(conflict?.error?.hint ?? "").toContain("metadata");
   });
+
+  test("[VSIG-016] priority window guard obeys (priority, key) order even when lexical key order inverts it", async () => {
+    const tskTop = { id: "tsk-001", kind: "night", note: "s1", updatedAt: "t1" };
+    const bulkLow = { id: "bulk-01", kind: "day", note: "s2", updatedAt: "t1" };
+    const entities = [tskTop, bulkLow];
+    const f = makeAcc();
+    f.setFetch({ entities, cas: "v1" });
+    const prioAcc: RegisteredQueryAccessor = { ...f.acc, priority: (e) => (e["kind"] === "night" ? 0 : 1) };
+    const state = widgetCodec.hashState(PROTOCOL_VERSION, entities);
+    const base = baselineFor(entities, "v1");
+
+    const cutBulk = parseToken(formatToken({ scope: widgetScope, state, cas: "v1", viewSig: { cutKey: "bulk-01", hop: 0 } }));
+    const cutTsk = parseToken(formatToken({ scope: widgetScope, state, cas: "v1", viewSig: { cutKey: "tsk-001", hop: 0 } }));
+
+    for (const prev of [null, base] as const) {
+      const allowHighPrio = await checkVisibilityAndCas(
+        makeCtx(),
+        prioAcc,
+        widgetCodec,
+        cutBulk,
+        widgetScope,
+        {},
+        prev,
+        "tsk-001",
+        [],
+        null,
+        widgetInput({}, { id: "tsk-001" }),
+      );
+      expect(allowHighPrio).toBe(null);
+
+      const blockLowPrio = await checkVisibilityAndCas(
+        makeCtx(),
+        prioAcc,
+        widgetCodec,
+        cutTsk,
+        widgetScope,
+        {},
+        prev,
+        "bulk-01",
+        [],
+        null,
+        widgetInput({}, { id: "bulk-01" }),
+      );
+      expect(blockLowPrio?.outcome).toBe("CONFLICT");
+      expect(blockLowPrio?.exitCode).toBe(4);
+      expect(blockLowPrio?.error?.code).toBe("HIDDEN_TARGET");
+    }
+  });
+
+  test("[VSIG-017] CAS_CONFLICT divergence frame honors ViewSig window cut without leaking out-of-cut entities", async () => {
+    const f = makeAcc();
+    const prevEntities = [WIDGET_A, WIDGET_B];
+    const currEntities = [
+      { ...WIDGET_A, kind: "alpha-v2" },
+      { ...WIDGET_B, kind: "beta-secret-v2" },
+    ];
+    f.setFetch({ entities: currEntities, cas: "v2" });
+    const cutFirst = tokenFor(prevEntities, "v1", { fields: ["kind"], budget: 1 });
+    const conflict = await checkVisibilityAndCas(
+      makeCtx(),
+      f.acc,
+      widgetCodec,
+      cutFirst,
+      widgetScope,
+      {},
+      baselineFor(prevEntities, "v1"),
+      "w-1",
+      ["kind"],
+      null,
+      widgetInput(),
+    );
+    expect(conflict?.outcome).toBe("CONFLICT");
+    expect(conflict?.error?.code).toBe("CAS_CONFLICT");
+    expect(conflict?.frame?.text ?? "").not.toContain("w-2");
+  });
+
+  test("[SDK-005] plan mode emits intended transition lines without requiring an undocumented plan hook", async () => {
+    const f = makeAcc();
+    const tok = tokenFor([WIDGET_A], "v1");
+    f.setFetch({ notModified: true });
+    const defNoHook = {
+      args: WidgetArgsSchema,
+      readScope: "wscope",
+      writeScope: (a: WidgetArgs & { readonly kind?: string }) => ({ kind: a.kind }),
+      targetKey: (a: WidgetArgs) => a.id,
+      run: commitEmpty,
+    };
+    const planned = await runPlanMode(
+      defNoHook,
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
+    const bodyLines = (planned.frame?.text ?? "")
+      .split("\n")
+      .slice(1)
+      .filter((l) => l.trim().length > 0);
+    expect(bodyLines.length).toBeGreaterThan(0);
+  });
 });
diff --git a/packages/sdk/tests/query-pipeline.test.ts b/packages/sdk/tests/query-pipeline.test.ts
--- a/packages/sdk/tests/query-pipeline.test.ts
+++ b/packages/sdk/tests/query-pipeline.test.ts
@@ -4,8 +4,10 @@ import {
   type BaselineEntry,
   type EntityRecord,
   type JsonObject,
+  type JsonSchemaSpec,
   PROTOCOL_VERSION,
+  type StandardSchemaResult,
   type TransportCapabilities,
   type TransportInvocationInput,
   encodeBase64Url,
@@ -13,6 +15,7 @@ import {
 } from "@dyffr/contracts";
 import { computeAttestation } from "@dyffr/merkle";
 import { createMemoryStore } from "@dyffr/store";
 import { createFieldsRegistry, parseToken } from "@dyffr/viewsig";
+import { dyffr } from "../src/index";
 import {
   buildPrevInput,
   loadPrevEntry,
@@ -238,4 +241,69 @@ describe("sdk query snapshot decisions", () => {
     expect(meta?.known_fields?.["dAb2"]).toStrictEqual(["id", "region"]);
     expect(meta?.authz_identity).toBe("authz-digest");
   });
+
+  test("[SDK-006] app.invoke maps non-array sync.fields to structured ERROR instead of throwing uncaught CodecError", async () => {
+    const Filters: JsonSchemaSpec<EntityRecord> = {
+      type: "object",
+      properties: {},
+      decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
+    };
+    const app = dyffr
+      .app({ name: "nonarray-fields", version: PROTOCOL_VERSION, store: createMemoryStore() })
+      .authz(async () => ({ principal: "p", scope: "s" }))
+      .entity(SamplePolicy)
+      .query("samples", {
+        filters: Filters,
+        fetch: async () => ({ entities: [SAMPLE_A], cas: "v1" }),
+      });
+
+    for (const badFields of ["region", null, { region: 1 }] as const) {
+      const badSync = JSON.parse(JSON.stringify({ fields: badFields })) as TransportInvocationInput["sync"];
+      const res = await app.invoke({ command: "samples", args: {}, sync: badSync, traceId: "tr-nonarray" });
+      expect(res.outcome).toBe("ERROR");
+      expect(res.exitCode).toBe(1);
+      expect(typeof res.error?.code).toBe("string");
+    }
+  });
+
+  test("[VSIG-014] replaying compact percent-encoded cut_key as sync.after does not overlap page boundary", async () => {
+    const Filters: JsonSchemaSpec<EntityRecord> = {
+      type: "object",
+      properties: {},
+      decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
+    };
+    const entities: readonly EntityRecord[] = [
+      { id: "a", region: "eu", tag: "1" },
+      { id: "b", region: "eu", tag: "2" },
+      { id: "slash/key", region: "eu-long-padding-text-to-force-budget", tag: "3" },
+      { id: "z", region: "eu-very-long-trailing-payload-padding-so-budget-cuts-at-slash-key-1234567890", tag: "4" },
+    ];
+    const app = dyffr
+      .app({ name: "cut-encode", version: PROTOCOL_VERSION, store: createMemoryStore() })
+      .authz(async () => ({ principal: "p", scope: "s" }))
+      .entity(SamplePolicy)
+      .query("samples", {
+        filters: Filters,
+        fetch: async () => ({ entities, cas: "v1" }),
+      });
+    const p1 = await app.invoke({
+      command: "samples",
+      args: {},
+      sync: { fields: ["region"], budget: 45, format: "compact" },
+      traceId: "cut-p1",
+    });
+    expect(p1.exitCode).toBe(0);
+    const tok = p1.frame?.token ?? "";
+    expect(tok).toContain("cslash%2Fkey");
+    const boundaryLine = (p1.frame?.text ?? "").split("\n").at(-1) ?? "";
+    const printedCut = boundaryLine.split(">").at(-1)?.trim() ?? "";
+    expect(printedCut).toBe("slash%2Fkey");
+
+    const p2 = await app.invoke({
+      command: "samples",
+      args: {},
+      sync: { fields: ["region"], after: printedCut, format: "json" },
+      traceId: "cut-p2",
+    });
+    expect(p2.exitCode).toBe(0);
+    const ids = (p2.renderEntities ?? []).map((e) => e["id"]);
+    expect(ids).toStrictEqual(["z"]);
+  });
 });
diff --git a/packages/sdk/tests/sdk-factory.test.ts b/packages/sdk/tests/sdk-factory.test.ts
--- a/packages/sdk/tests/sdk-factory.test.ts
+++ b/packages/sdk/tests/sdk-factory.test.ts
@@ -5,6 +5,7 @@ import {
   type JsonObject,
   type JsonSchemaSpec,
   PROTOCOL_VERSION,
+  type StandardSchemaLike,
   type StandardSchemaResult,
   type TransportInvocationResult,
   encodeBase64Url,
@@ -185,4 +186,25 @@ describe("sdk app builder edges", () => {
     );
     expect(res.error?.hint ?? "").toContain("requires filters");
   });
+
+  test("[SDK-007] accepts spec-conformant @standard-schema/v1 filters without optional jsonSchema property", async () => {
+    const specOnlyFilters: StandardSchemaLike<JsonObject> = {
+      "~standard": {
+        version: 1,
+        vendor: "legacy-api",
+        validate: (value) => ({ value: typeof value === "object" && value !== null ? (value as JsonObject) : {} }),
+      },
+    };
+    const app = dyffr
+      .app({ name: "std-only", version: PROTOCOL_VERSION, capabilities: { wal: false } })
+      .authz(async () => ({ principal: "p-std", scope: "ops" }))
+      .entity(EdgePolicy)
+      .query("edges", {
+        filters: specOnlyFilters,
+        fetch: async () => ({ entities: [{ id: "e-1" }], cas: "v1" }),
+      });
+    const res = await app.invoke({ command: "edges", args: {}, sync: { format: "compact" }, traceId: "tr-std-only" });
+    expect(res.outcome).toBe("OK");
+    expect(res.exitCode).toBe(0);
+  });
 });
diff --git a/packages/sdk/tests/engine-hooks.test.ts b/packages/sdk/tests/engine-hooks.test.ts
--- a/packages/sdk/tests/engine-hooks.test.ts
+++ b/packages/sdk/tests/engine-hooks.test.ts
@@ -352,4 +352,113 @@ describe("sdk engine override hooks", () => {
     expect(spy.baselineReads()).toBe(0);
     expect(spy.scopeMetaReads()).toBe(0);
   });
+
+  test("[SDK-008] volatile field in sync.fields bypasses unchanged shortcut and emits live values on CAS-unchanged widening", async () => {
+    const store = createMemoryStore();
+    const VolPolicy = bindEntityPolicy<EntityRecord>("Vol", { key: "id", volatile: ["etaMin"] }, ["id", "status", "etaMin"]);
+    let liveEta = 111;
+    const app = dyffr
+      .app({ name: "vol-cas-unchanged", version: PROTOCOL_VERSION, store })
+      .authz(async () => IDENTITY)
+      .entity(VolPolicy)
+      .query("items", {
+        filters: ItemsFilterSchema,
+        fetch: async () => ({ entities: [{ id: "i-1", status: "open", etaMin: liveEta }], cas: "v1" }),
+      });
+
+    const base = await app.invoke({ command: "items", args: {}, sync: { fields: ["status", "etaMin"], format: "compact" }, traceId: "v-a0" });
+    liveEta = 222;
+    const sameFieldsPoll = await app.invoke({
+      command: "items",
+      args: {},
+      sync: { since: base.frame?.token ?? "", fields: ["status", "etaMin"], format: "compact" },
+      traceId: "v-a1",
+    });
+    expect(sameFieldsPoll.frame?.text).not.toBe("=");
+    expect(sameFieldsPoll.frame?.text ?? "").toContain("222");
+
+    liveEta = 111;
+    const narrow = await app.invoke({ command: "items", args: {}, sync: { fields: ["status"], format: "compact" }, traceId: "v-b0" });
+    liveEta = 444;
+    const widened = await app.invoke({
+      command: "items",
+      args: {},
+      sync: { since: narrow.frame?.token ?? "", fields: ["status", "etaMin"], format: "compact" },
+      traceId: "v-b1",
+    });
+    expect(widened.frame?.text ?? "").toContain("444");
+    expect(widened.frame?.text ?? "").not.toContain("111");
+  });
+
+  test("[SDK-009] windowed --since omits ifNoneMatchCas and detects upstream state change even when CAS matches", async () => {
+    const store = createMemoryStore();
+    let liveStatus = "pending";
+    const seenIfNoneMatch: (string | undefined)[] = [];
+    const app = dyffr
+      .app({ name: "win-stale-up", version: PROTOCOL_VERSION, store })
+      .authz(async () => IDENTITY)
+      .entity(ItemPolicy)
+      .query("items", {
+        filters: ItemsFilterSchema,
+        fetch: async (params) => {
+          seenIfNoneMatch.push(params.ifNoneMatchCas);
+          return {
+            entities: [
+              { id: "i-1", rev: "r1", etaMin: 30, status: liveStatus },
+              { id: "i-2", rev: "r1", etaMin: 45, status: "pending" },
+            ],
+            cas: "v1",
+          };
+        },
+      });
+    const win = await app.invoke({ command: "items", args: {}, sync: { fields: ["status"], budget: 1, format: "compact" }, traceId: "wu-0" });
+    liveStatus = "packed";
+    const poll = await app.invoke({
+      command: "items",
+      args: {},
+      sync: { since: win.frame?.token ?? "", fields: ["status"], budget: 1, format: "compact" },
+      traceId: "wu-1",
+    });
+    expect(seenIfNoneMatch.at(-1)).toBe(undefined);
+    expect(poll.frame?.kind).toBe("delta");
+    expect(poll.frame?.text ?? "").toContain('~ i-1 /status: "pending"→"packed"');
+  });
+
+  test("[SDK-010] open-schema d<Fields4> windowed slice emits =:<NewCAS> without false displacement after priority shift", async () => {
+    const TaskOpen = dyffr.bind("Task", {
+      key: "id",
+      identity: ["worker", "shift"],
+      volatile: ["etaMin", "updatedAt"],
+      secret: ["pin"],
+      noise: ["reqId"],
+      keyedMaps: { loads: "pallet" },
+    });
+    const mk = (id: string, shift: "night" | "day", updatedAt: string): EntityRecord => ({
+      id,
+      worker: `w-${id}`,
+      shift,
+      status: "pending",
+      site: { bay: `bay-padding-${id}-0001`, note: "" },
+      loads: { [`plt-${id}`]: { qty: 1, weight: 50 } },
+      etaMin: 25,
+      updatedAt,
+      pin: `pin-${id}`,
+      reqId: `req-${id}`,
+    });
+    let cas = "v1";
+    let rows: EntityRecord[] = [
+      mk("tsk-001", "night", "t1"),
+      mk("tsk-002", "day", "t1"),
+      mk("tsk-003", "day", "t1"),
+      mk("tsk-004", "day", "t1"),
+      ...Array.from({ length: 16 }, (_, i) => mk(`bulk-${String(i + 1).padStart(2, "0")}`, "day", "t1")),
+    ];
+    const app = dyffr
+      .app({ name: "open-vol", version: PROTOCOL_VERSION, store: createMemoryStore() })
+      .authz(async () => IDENTITY)
+      .entity(TaskOpen)
+      .query("tasks", {
+        filters: ItemsFilterSchema,
+        priority: (t) => (t["shift"] === "night" ? 0 : 1),
+        fetch: async () => ({ entities: rows, cas }),
+      });
+    const view = { fields: ["status", "site", "loads", "etaMin"], budget: 75, format: "compact" as const };
+    const q1 = await app.invoke({ command: "tasks", args: {}, sync: view, traceId: "ov-1" });
+    rows = [mk("tsk-001", "night", "t1"), mk("tsk-002", "day", "t1"), mk("tsk-003", "day", "t1"), mk("tsk-004", "night", "t1")];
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
diff --git a/packages/sdk/tests/examples-edges.test.ts b/packages/sdk/tests/examples-edges.test.ts
--- a/packages/sdk/tests/examples-edges.test.ts
+++ b/packages/sdk/tests/examples-edges.test.ts
@@ -117,17 +117,17 @@ describe("stateful-sqlite example edges", () => {
     const fields = await app.invoke({
       command: "tasks",
       args: {},
       sync: { fields: ["id", "state"], format: "compact" },
       traceId: "sq-s3",
     });
     const fieldsTok = fields.frame?.token ?? "";
-    expect(fieldsTok).toContain("~");
+    expect(fieldsTok).toContain("~f");
     const viaFields = await app.invoke({
       command: "completeTask",
       args: { id: "task-2" },
       sync: { ifState: fieldsTok, format: "compact" },
       traceId: "sq-s4",
     });
-    expect(viaFields.exitCode).toBe(4);
-    expect(viaFields.error?.code).toBe("UNKNOWN_FIELDS_DIGEST");
+    expect(viaFields.exitCode).toBe(0);
+    expect(viaFields.error?.code).not.toBe("UNKNOWN_FIELDS_DIGEST");
   });
 
   test("sqliteInvoke covers the direct entrypoint including unknown commands", async () => {
```

Say **`next`** for **Part 4/4** (`e2e-shop-walkthrough.test.ts`, `sdk.test.ts`, new `dist-qa.test.ts`, and final verification/close-out runner).



**Part 4/4 (`sdk.test.ts`, `e2e-shop-walkthrough.test.ts`, new `dist-qa.test.ts`, and final verification & close-out runner)**

### Findings caught by this part
- `mutate-viewsig-full-snapshot-bloat` (`sdk.test.ts` fix masked `+` assertion)
- `conflict-divergence-frame-viewsig-window-leak` (`e2e-shop-walkthrough.test.ts` `[E2E-SHOP-002]`)
- `occ-conflict-exact-diff-degenerates-snapshot` (`e2e-shop-walkthrough.test.ts` `[E2E-SHOP-003]`)
- `empty-add-sku-keyedmap-corruption` (`e2e-shop-walkthrough.test.ts` `[E2E-SHOP-004]`)
- `nonpositive-qty-accepted` (`e2e-shop-walkthrough.test.ts` `[E2E-SHOP-004]`)
- `json-render-secret-hmac-not-masked` (`e2e-shop-walkthrough.test.ts` `[E2E-SHOP-004]`)
- `widening-always-snapshot-no-delta-ops` (`e2e-shop-walkthrough.test.ts` `[E2E-SHOP-005]`)
- `window-delta-stale-upstream` (`e2e-shop-walkthrough.test.ts` `[E2E-SHOP-006]`)
- `window-entrant-no-reveal-viewsig-write-passes` (`e2e-shop-walkthrough.test.ts` `[E2E-SHOP-007]`)
- `gate-timeout-digest-unanchored-snapshot-regression` & `gate-timeout-frame-ignores-fieldmask` (`e2e-shop-walkthrough.test.ts` `[E2E-SHOP-008]`)
- `rp-after-cutkey-encoding-page-overlap` (`e2e-shop-walkthrough.test.ts` `[E2E-SHOP-009]`)
- `codec-frame-never-emits-delta` (`dist-qa.test.ts` `[DIST-003]`)
- `sdk-mutate-first-call-internal-error-silent-commit` (`dist-qa.test.ts` `[DIST-004]`)
- `purecore-assertvisible-unknown-fields-digest` (`dist-qa.test.ts` `[DIST-005]`)
- `demo-driver-cas-conflict-ambiguous-exit6` (`dist-qa.test.ts` `[DIST-006]`)
- `demo-volatile-rotation-false-displacement` (`dist-qa.test.ts` `[DIST-007]`)
- `demo-window-guard-priority-blind` (`dist-qa.test.ts` `[DIST-008]`)
- `tb-empty-dist-bundles` (`dist-qa.test.ts` `[DIST-009]`)
- `tb-dts-node16-resolution` (`dist-qa.test.ts` `[DIST-010]`)

---

### Part 4/4 Diff Patch

Save as `/tmp/part4.patch` and apply with `git apply /tmp/part4.patch`:

```diff
diff --git a/packages/sdk/tests/sdk.test.ts b/packages/sdk/tests/sdk.test.ts
--- a/packages/sdk/tests/sdk.test.ts
+++ b/packages/sdk/tests/sdk.test.ts
@@ -58,8 +58,10 @@ describe("@dyffr/sdk + examples integration", () => {
         traceId: "t4",
       });
       expect(mut.exitCode).toBe(0);
-      expect(mut.frame?.text).toContain("+ ord-001");
-      expect(mut.frame?.text).toContain('status="packed"');
+      expect(mut.frame?.kind).toBe("delta");
+      expect(mut.frame?.text).toContain('~ ord-001 /status: "pending"→"packed"');
+      expect(mut.frame?.text).not.toContain("+ ord-001");
+      expect(mut.frame?.text).not.toContain("ord-002");
       const replay = await coldInstance.invoke({
         command: "updateOrder",
         args: { id: "ord-001", status: "packed" },
diff --git a/packages/sdk/tests/e2e-shop-walkthrough.test.ts b/packages/sdk/tests/e2e-shop-walkthrough.test.ts
--- a/packages/sdk/tests/e2e-shop-walkthrough.test.ts
+++ b/packages/sdk/tests/e2e-shop-walkthrough.test.ts
@@ -1,5 +1,6 @@
 import { describe, expect, test } from "bun:test";
+import { readFileSync, writeFileSync } from "node:fs";
 import { join } from "node:path";
 import type { JsonObject, TransportInvocationResult } from "@dyffr/contracts";
 import { parseToken } from "@dyffr/viewsig";
 import { createShopApp } from "../../../examples/shop/src/shop.wire";
@@ -282,4 +283,241 @@ describe("shop walkthrough turn 6", () => {
       expect(page2.frame?.text).toContain("ord-002");
       expect(page2.frame?.text.includes("ord-001 cardToken")).toBe(false);
     });
   });
+
+  test("[E2E-SHOP-002] CAS_CONFLICT divergence frame honors ViewSig window cut without leaking out-of-cut entities", async () => {
+    await withTempDir(async (dir) => {
+      const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+      const win = await readOrders(app, { fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "div-win");
+      const winTok = win.frame?.token ?? "";
+      const full = await fullToken(app, "div-full");
+      await updateOrder(app, { id: "ord-001", status: "shipped" }, { ifState: full, opId: "op-div-1" }, "div-u1");
+      const full2 = await fullToken(app, "div-full-2");
+      await updateOrder(app, { id: "ord-004", status: "canceled" }, { ifState: full2, opId: "op-div-2" }, "div-u2");
+      const conflict = await updateOrder(app, { id: "ord-001", status: "canceled" }, { ifState: winTok, opId: "op-div-3" }, "div-c");
+      expect(conflict.exitCode).toBe(4);
+      expect(conflict.error?.code).toBe("CAS_CONFLICT");
+      expect(conflict.frame?.text ?? "").not.toContain("ord-003");
+      expect(conflict.frame?.text ?? "").not.toContain("ord-004");
+      expect(conflict.frame?.text ?? "").not.toContain("spam-01");
+    });
+  });
+
+  test("[E2E-SHOP-003] trailer-less CAS_CONFLICT with >=2 upstream changes emits exact ~ divergence instead of snapshot", async () => {
+    await withTempDir(async (dir) => {
+      const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+      const staleTok = await fullToken(app, "multi-base");
+      await updateOrder(app, { id: "ord-002", status: "packed" }, { ifState: staleTok, opId: "op-m1" }, "multi-u1");
+      const midTok = await fullToken(app, "multi-mid");
+      await updateOrder(app, { id: "ord-003", status: "packed" }, { ifState: midTok, opId: "op-m2" }, "multi-u2");
+      const conflict = await updateOrder(app, { id: "ord-001", status: "shipped" }, { ifState: staleTok, opId: "op-m3" }, "multi-c");
+      expect(conflict.exitCode).toBe(4);
+      expect(conflict.error?.code).toBe("CAS_CONFLICT");
+      expect(conflict.frame?.kind).toBe("delta");
+      expect(conflict.frame?.text ?? "").toContain("~ ord-002 /status:");
+      expect(conflict.frame?.text ?? "").toContain("~ ord-003 /status:");
+      expect(conflict.frame?.text ?? "").not.toContain("+ ord-001");
+    });
+  });
+
+  test("[E2E-SHOP-004] shop rejects empty addSku and non-positive qty and masks secrets in --format json", async () => {
+    await withTempDir(async (dir) => {
+      const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+      const tok = await fullToken(app, "val-base");
+      const emptySku = await updateOrder(
+        app,
+        { id: "ord-001", addSku: "", qty: 1 },
+        { ifState: tok, opId: "op-empty-sku" },
+        "val-empty-sku",
+      );
+      expect(emptySku.exitCode).toBe(1);
+      for (const badQty of [0, -5] as const) {
+        const badQtyRes = await updateOrder(
+          app,
+          { id: "ord-001", addSku: "sku-7", qty: badQty },
+          { ifState: tok, opId: `op-qty-${String(badQty)}` },
+          `val-qty-${String(badQty)}`,
+        );
+        expect(badQtyRes.exitCode).toBe(1);
+      }
+      const jsonRead = await readOrders(app, { format: "json" }, "val-json");
+      expect(jsonRead.exitCode).toBe(0);
+      const parsed = JSON.parse(jsonRead.frame?.json ?? "{}") as { readonly entities: readonly Record<string, JsonObject | string>[] };
+      expect(String(parsed.entities[0]?.["cardToken"] ?? "").startsWith("hmac:")).toBe(false);
+    });
+  });
+
+  test("[E2E-SHOP-005] pure field widening on shop emits ~ +/tier delta ops instead of full snapshot", async () => {
+    await withTempDir(async (dir) => {
+      const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+      const narrow = await readOrders(app, { fields: ["status"], format: "compact" }, "wid-narrow");
+      const widened = await readOrders(
+        app,
+        { since: narrow.frame?.token ?? "", fields: ["status", "tier"], format: "compact" },
+        "wid-wide",
+      );
+      expect(widened.exitCode).toBe(0);
+      expect(widened.frame?.kind).toBe("delta");
+      expect(widened.frame?.text ?? "").toContain('~ ord-001 +/tier "vip"');
+      expect(widened.frame?.text ?? "").not.toContain("+ ord-001");
+    });
+  });
+
+  test("[E2E-SHOP-006] windowed --since poll detects direct upstream orders.json edits without CAS bump", async () => {
+    await withTempDir(async (dir) => {
+      const dbDir = join(dir, "qa-db");
+      await withEnv({ DYFFR_QA_DB: dbDir }, async () => {
+        const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+        const win = await readOrders(app, { fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "up-win");
+        const winTok = win.frame?.token ?? "";
+        const ordersPath = join(dbDir, "orders.json");
+        const raw = JSON.parse(readFileSync(ordersPath, "utf8")) as JsonObject[];
+        const edited = raw.map((o) => (o["id"] === "ord-001" ? { ...o, status: "packed" } : o));
+        writeFileSync(ordersPath, JSON.stringify(edited));
+        const poll = await readOrders(
+          app,
+          { since: winTok, fields: ["status", "ship", "items"], budget: 75, format: "compact" },
+          "up-poll",
+        );
+        expect(poll.exitCode).toBe(0);
+        expect(poll.frame?.text).not.toBe("=");
+        expect(poll.frame?.text ?? "").toContain('~ ord-001 /status: "pending"→"packed"');
+      });
+    });
+  });
+
+  test("[E2E-SHOP-007] deleting in-window vip reveals entrant inside prior cutKey and rejects unrevealed blind-spot writes", async () => {
+    await withTempDir(async (dir) => {
+      const dbDir = join(dir, "qa-db");
+      await withEnv({ DYFFR_QA_DB: dbDir }, async () => {
+        const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+        const initTok = await fullToken(app, "ent-seed");
+        await updateOrder(app, { id: "ord-003", status: "pending" }, { ifState: initTok, opId: "op-ent-init" }, "ent-init");
+        const ordersPath = join(dbDir, "orders.json");
+        const raw = JSON.parse(readFileSync(ordersPath, "utf8")) as JsonObject[];
+        const promoted = raw.map((o) => (o["id"] === "ord-004" ? { ...o, tier: "vip" } : o));
+        writeFileSync(ordersPath, JSON.stringify(promoted));
+        const baseRead = await readOrders(app, { fields: ["status", "ship", "items"], budget: 75, format: "compact" }, "ent-base");
+        const baseTok = baseRead.frame?.token ?? "";
+        expect(baseTok).toContain("cord-004");
+        expect(baseRead.frame?.text ?? "").not.toContain("ord-002");
+        const afterDelete = promoted.filter((o) => o["id"] !== "ord-004");
+        writeFileSync(ordersPath, JSON.stringify(afterDelete));
+        const fullNow = await fullToken(app, "ent-full");
+        await updateOrder(app, { id: "ord-003", status: "packed" }, { ifState: fullNow, opId: "op-ent-bump" }, "ent-bump");
+        const poll = await readOrders(
+          app,
+          { since: baseTok, fields: ["status", "ship", "items"], budget: 75, format: "compact" },
+          "ent-poll",
+        );
+        expect(poll.exitCode).toBe(0);
+        expect(poll.frame?.text ?? "").toMatch(/^> ord-002 /m);
+        expect(poll.frame?.text ?? "").not.toMatch(/^< /m);
+      });
+    });
+  });
+
+  test("[E2E-SHOP-008] shop GATE_TIMEOUT frame respects field mask and emits anchored StateDigest for next delta", async () => {
+    await withTempDir(async (dir) => {
+      const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+      const masked = await readOrders(app, { fields: ["customer", "tier"], format: "compact" }, "gt-mask-base");
+      const mTok = masked.frame?.token ?? "";
+      const gtMasked = await updateOrder(
+        app,
+        { id: "ord-001", status: "packed" },
+        { ifState: mTok, opId: "op-gt-mask", until: "etaMin <= 0", timeoutMs: 30, format: "compact" },
+        "gt-mask-to",
+      );
+      expect(gtMasked.exitCode).toBe(5);
+      expect(gtMasked.frame?.text ?? "").not.toContain("ship=");
+      expect(gtMasked.frame?.text ?? "").not.toContain("items=");
+      expect(gtMasked.frame?.text ?? "").not.toContain("cardToken=");
+
+      const realTok = await fullToken(app, "gt-real-base");
+      const gtFull = await updateOrder(
+        app,
+        { id: "ord-003", status: "canceled" },
+        { ifState: realTok, opId: "op-gt-anchor", until: "etaMin <= 0", timeoutMs: 30, format: "compact" },
+        "gt-anchor-to",
+      );
+      expect(gtFull.exitCode).toBe(5);
+      const gtTok = gtFull.frame?.token ?? "";
+      expect(parseToken(gtTok).state).toBe(parseToken(realTok).state);
+      await updateOrder(app, { id: "ord-004", status: "packed" }, { ifState: realTok, opId: "op-gt-bump" }, "gt-bump");
+      const afterGt = await readOrders(app, { since: gtTok, format: "compact" }, "gt-next");
+      expect(afterGt.frame?.kind).toBe("delta");
+      expect(afterGt.frame?.text ?? "").toContain('~ ord-004 /status: "pending"→"packed"');
+      expect(afterGt.frame?.text ?? "").not.toContain("+ ord-001");
+    });
+  });
+
+  test("[E2E-SHOP-009] shop compact pagination cut_key with '/' replays into --after without page overlap", async () => {
+    await withTempDir(async (dir) => {
+      const dbDir = join(dir, "qa-db");
+      await withEnv({ DYFFR_QA_DB: dbDir }, async () => {
+        const app = createShopApp({ cacheDir: join(dir, "cache"), stateDir: join(dir, "state") });
+        await fullToken(app, "slash-init");
+        const ordersPath = join(dbDir, "orders.json");
+        const seeded = [
+          {
+            id: "a",
+            customer: "c1",
+            tier: "std",
+            status: "pending",
+            ship: { city: "A", zip: "1", note: "" },
+            items: {},
+            etaMin: 10,
+            updatedAt: "t1",
+            cardToken: "tok_1",
+            reqId: "r1",
+          },
+          {
+            id: "slash/key",
+            customer: "c2",
+            tier: "std",
+            status: "pending",
+            ship: { city: "B-padding-to-trigger-budget-cut", zip: "2", note: "" },
+            items: {},
+            etaMin: 10,
+            updatedAt: "t1",
+            cardToken: "tok_2",
+            reqId: "r2",
+          },
+          {
+            id: "z",
+            customer: "c3",
+            tier: "std",
+            status: "pending-very-long-trailing-padding-to-exclude-z-from-page-one-1234567890",
+            ship: { city: "C", zip: "3", note: "" },
+            items: {},
+            etaMin: 10,
+            updatedAt: "t1",
+            cardToken: "tok_3",
+            reqId: "r3",
+          },
+        ];
+        writeFileSync(ordersPath, JSON.stringify(seeded));
+        const p1 = await readOrders(app, { fields: ["status"], budget: 28, format: "compact" }, "slash-p1");
+        expect(p1.exitCode).toBe(0);
+        const tok1 = p1.frame?.token ?? "";
+        expect(tok1).toContain("cslash%2Fkey");
+        const printedCut = (p1.frame?.text ?? "").split("\n").at(-1)?.split(">").at(-1)?.trim() ?? "";
+        expect(printedCut).toBe("slash%2Fkey");
+        const p2 = await readOrders(app, { fields: ["status"], after: printedCut, format: "compact" }, "slash-p2");
+        expect(p2.exitCode).toBe(0);
+        expect(p2.frame?.text ?? "").toContain("z");
+        expect(p2.frame?.text ?? "").not.toContain("slash/key");
+      });
+    });
+  });
 });
diff --git a/packages/sdk/tests/dist-qa.test.ts b/packages/sdk/tests/dist-qa.test.ts
new file mode 100644
--- /dev/null
+++ b/packages/sdk/tests/dist-qa.test.ts
@@ -0,0 +1,246 @@
+import { describe, expect, test } from "bun:test";
+import { existsSync, readFileSync, readdirSync } from "node:fs";
+import { join } from "node:path";
+import { pathToFileURL } from "node:url";
+import { type EntityRecord, type JsonObject, type JsonSchemaSpec, PROTOCOL_VERSION, type StandardSchemaResult } from "@dyffr/contracts";
+import { spawnCliWithOptions, withTempDir } from "../../../scripts/test-invariants";
+
+const pkgsDir = join(import.meta.dir, "../..");
+
+function distEntryUrl(pkg: string): string {
+  const p = join(pkgsDir, pkg, "dist/index.js");
+  expect(existsSync(p)).toBe(true);
+  return pathToFileURL(p).href;
+}
+
+const EmptyFilterSchema: JsonSchemaSpec<EntityRecord> = {
+  type: "object",
+  properties: {},
+  decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
+};
+
+describe("packaged dist QA regressions", () => {
+  test("[DIST-003] compiled dist @dyffr/codec and @dyffr/sdk emit ~ transition deltas on upstream changes", async () => {
+    const codecDist = (await import(distEntryUrl("codec"))) as typeof import("@dyffr/codec");
+    const sdkDist = (await import(distEntryUrl("sdk"))) as typeof import("../src/index");
+    const policy = codecDist.bindEntityPolicy("Order", {
+      key: "id",
+      identity: ["customer", "tier"],
+      volatile: ["etaMin", "updatedAt"],
+      secret: ["cardToken"],
+      noise: ["reqId"],
+      keyedMaps: { items: "sku" },
+    });
+    const codec = codecDist.createCodec(policy, { crypto: { hmac: () => "hmac:test" } });
+    const e1: EntityRecord = { id: "o1", customer: "alice", tier: "vip", status: "pending", etaMin: 25, updatedAt: 1, cardToken: "t1" };
+    const e2: EntityRecord = { ...e1, status: "shipped" };
+    const scope = codecDist.computeScope(PROTOCOL_VERSION, "orders", {}, { principal: "p", scope: "s" }, codec.schemaHash);
+    const st1 = codec.hashState(PROTOCOL_VERSION, [e1]);
+    const delta = codec.frame({
+      scope,
+      prev: { state: st1, cas: "v1", entities: [e1] },
+      curr: { state: codec.hashState(PROTOCOL_VERSION, [e2]), cas: "v2", entities: [e2] },
+      view: { fields: ["status"] },
+    });
+    expect(delta.kind).toBe("delta");
+    expect(delta.text).toContain('~ o1 /status: "pending"→"shipped"');
+
+    let status = "pending";
+    let rev = 1;
+    const app = sdkDist.dyffr
+      .app({ name: "dist-delta", version: PROTOCOL_VERSION, store: sdkDist.Store.memory("dist-delta") })
+      .authz(async () => ({ principal: "p", scope: "s" }))
+      .entity(sdkDist.dyffr.bind("Order", { key: "id", volatile: ["etaMin"] }))
+      .query("orders", {
+        filters: EmptyFilterSchema,
+        fetch: async () => ({ entities: [{ id: "ord-001", status, etaMin: 10 }], cas: `v${String(rev)}` }),
+      });
+    const q1 = await app.invoke({ command: "orders", args: {}, sync: { fields: ["status"], format: "compact" }, traceId: "dd-1" });
+    status = "shipped";
+    rev = 2;
+    const q2 = await app.invoke({
+      command: "orders",
+      args: {},
+      sync: { since: q1.frame?.token ?? "", fields: ["status"], format: "compact" },
+      traceId: "dd-2",
+    });
+    expect(q2.frame?.kind).toBe("delta");
+    expect(q2.frame?.text ?? "").toContain("~ ord-001 /status:");
+  });
+
+  test("[DIST-004] compiled dist @dyffr/sdk first mutation commits and returns exit 0 frame without walRes crash", async () => {
+    const sdkDist = (await import(distEntryUrl("sdk"))) as typeof import("../src/index");
+    const TaskArgs: JsonSchemaSpec<EntityRecord> = {
+      type: "object",
+      properties: { id: { type: "string" }, status: { type: "string" } },
+      required: ["id"],
+      decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
+    };
+    await withTempDir(async (dir) => {
+      for (const store of [
+        sdkDist.Store.memory("dist-mem"),
+        sdkDist.Store.auto("dist-auto", { cacheDir: join(dir, "c"), stateDir: join(dir, "s") }),
+      ] as const) {
+        let status = "pending";
+        let rev = 1;
+        const app = sdkDist.dyffr
+          .app({ name: "dist-mut", version: PROTOCOL_VERSION, store })
+          .authz(async () => ({ principal: "p", scope: "s" }))
+          .entity(sdkDist.dyffr.bind("Order", { key: "id", volatile: ["etaMin"] }))
+          .query("orders", {
+            filters: EmptyFilterSchema,
+            fetch: async () => ({ entities: [{ id: "ord-001", status, etaMin: 10 }], cas: `v${String(rev)}` }),
+          })
+          .mutate("updateOrder", {
+            args: TaskArgs,
+            readScope: "orders",
+            writeScope: (a) => ({ status: a["status"] }),
+            targetKey: (a) => String(a["id"]),
+            requireOpId: true,
+            run: async ({ args }) => {
+              status = String(args["status"] ?? "packed");
+              rev += 1;
+              return { entities: [{ id: "ord-001", status, etaMin: 10 }], cas: `v${String(rev)}` };
+            },
+            reconcile: async () => ({ entities: [{ id: "ord-001", status, etaMin: 10 }], cas: `v${String(rev)}` }),
+          });
+        const first = await app.invoke({
+          command: "updateOrder",
+          args: { id: "ord-001", status: "packed" },
+          sync: { opId: "op-dist-first" },
+          traceId: "df-1",
+        });
+        expect(first.outcome).toBe("OK");
+        expect(first.exitCode).toBe(0);
+      }
+    });
+  });
+
+  test("[DIST-005] compiled dist @dyffr/codec + @dyffr/viewsig handle closed knownPaths without UNKNOWN_FIELDS_DIGEST", async () => {
+    const codecDist = (await import(distEntryUrl("codec"))) as typeof import("@dyffr/codec");
+    const viewsigDist = (await import(distEntryUrl("viewsig"))) as typeof import("@dyffr/viewsig");
+    const configWithKnown = JSON.parse(
+      JSON.stringify({
+        key: "id",
+        volatile: ["etaMin"],
+        knownPaths: ["id", "customer", "status", "etaMin"],
+      }),
+    ) as Parameters<typeof codecDist.bindEntityPolicy>[1];
+    const policy = codecDist.bindEntityPolicy("Order", configWithKnown);
+    expect(codecDist.exportPolicyIr(policy).isClosedSchema).toBe(true);
+    const codec = codecDist.createCodec(policy, { crypto: { hmac: () => "hmac:x" } });
+    const row = { id: "o1", customer: "alice", status: "pending", etaMin: 20 };
+    const scope = codecDist.computeScope(PROTOCOL_VERSION, "orders", {}, { principal: "p", scope: "s" }, codec.schemaHash);
+    const snap = codec.frame({
+      scope,
+      prev: null,
+      curr: { state: codec.hashState(PROTOCOL_VERSION, [row]), cas: "v1", entities: [row] },
+      view: { fields: ["status"] },
+    });
+    const tok = viewsigDist.parseToken(snap.token ?? "");
+    expect(() =>
+      viewsigDist.assertVisible(policy, tok.viewSig, { targetKey: "o1", requiredFields: ["status"], inWindow: () => true }),
+    ).not.toThrow();
+    expect(() =>
+      viewsigDist.assertVisible(policy, tok.viewSig, { targetKey: "o1", requiredFields: ["customer"], inWindow: () => true }),
+    ).toThrow(/masked/i);
+  });
+
+  test("[DIST-006] [DIST-007] [DIST-008] compiled dist @dyffr/sdk maps driver CAS throw, volatile rotation, and priority guard", async () => {
+    const sdkDist = (await import(distEntryUrl("sdk"))) as typeof import("../src/index");
+    const TaskArgs: JsonSchemaSpec<EntityRecord> = {
+      type: "object",
+      properties: { id: { type: "string" }, status: { type: "string" } },
+      required: ["id"],
+      decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
+    };
+    let rows: EntityRecord[] = [
+      { id: "tsk-001", shift: "night", status: "pending", site: { bay: "bay-padding-1" }, updatedAt: "u1" },
+      { id: "bulk-01", shift: "day", status: "pending", site: { bay: "bay-padding-2" }, updatedAt: "u1" },
+    ];
+    let rev = 1;
+    const app = sdkDist.dyffr
+      .app({ name: "dist-guards", version: PROTOCOL_VERSION, store: sdkDist.Store.memory("dist-guards") })
+      .authz(async () => ({ principal: "p", scope: "s" }))
+      .entity(sdkDist.dyffr.bind("Task", { key: "id", identity: ["shift"], volatile: ["updatedAt"] }))
+      .query("tasks", {
+        filters: EmptyFilterSchema,
+        priority: (t) => (t["shift"] === "night" ? 0 : 1),
+        fetch: async () => ({ entities: rows, cas: `v${String(rev)}` }),
+      })
+      .mutate("updateTask", {
+        args: TaskArgs,
+        readScope: "tasks",
+        writeScope: (a) => ({ status: a["status"] }),
+        targetKey: (a) => String(a["id"]),
+        requireOpId: true,
+        run: async ({ cas }) => {
+          if (cas !== `v${String(rev)}`) {
+            const err = new Error("cas") as Error & { code: string; actual: string };
+            err.code = "CAS_CONFLICT";
+            err.actual = `v${String(rev)}`;
+            throw err;
+          }
+          rev += 1;
+          return { entities: rows, cas: `v${String(rev)}` };
+        },
+      });
+
+    const winCutTsk = await app.invoke({ command: "tasks", args: {}, sync: { budget: 1, format: "compact" }, traceId: "dg-1" });
+    const blindWrite = await app.invoke({
+      command: "updateTask",
+      args: { id: "bulk-01", status: "staged" },
+      sync: { ifState: winCutTsk.frame?.token ?? "", opId: "op-dg-blind" },
+      traceId: "dg-2",
+    });
+    expect(blindWrite.exitCode).toBe(4);
+    expect(blindWrite.error?.code).toBe("HIDDEN_TARGET");
+
+    const staleTok = winCutTsk.frame?.token ?? "";
+    rev = 2;
+    const casThrow = await app.invoke({
+      command: "updateTask",
+      args: { id: "tsk-001", status: "packed" },
+      sync: { ifState: staleTok, opId: "op-dg-cas" },
+      traceId: "dg-3",
+    });
+    expect(casThrow.outcome).toBe("CONFLICT");
+    expect(casThrow.exitCode).toBe(4);
+    expect(casThrow.error?.code).toBe("CAS_CONFLICT");
+
+    const full = await app.invoke({ command: "tasks", args: {}, sync: { fields: ["status"], budget: 75, format: "compact" }, traceId: "dg-4" });
+    rows = rows.map((r) => ({ ...r, updatedAt: "u2" }));
+    rev = 3;
+    const volPoll = await app.invoke({
+      command: "tasks",
+      args: {},
+      sync: { since: full.frame?.token ?? "", fields: ["status"], budget: 75, format: "compact" },
+      traceId: "dg-5",
+    });
+    expect(volPoll.frame?.text).toBe("=:v3");
+  });
+
+  test("[DIST-009] [DIST-010] Node-supported dist bundles import cleanly and dist .d.ts relative imports end in .js", async () => {
+    const nodeBin = Bun.which("node");
+    expect(nodeBin).not.toBeNull();
+    if (nodeBin === null) return;
+    for (const nodePkg of ["contracts", "viewsig", "codec", "merkle", "cli"] as const) {
+      const url = distEntryUrl(nodePkg);
+      const res = await spawnCliWithOptions(
+        [nodeBin, "-e", `import(${JSON.stringify(url)}).then((m)=>{if(Object.keys(m).length===0)process.exit(2);})`],
+        { timeoutMs: 5000 },
+      );
+      expect(res.exitCode).toBe(0);
+    }
+
+    const specRe = /\bfrom\s+["'](\.[^"']+)["']/g;
+    for (const pkg of ["contracts", "viewsig", "codec", "merkle", "store", "store-redis", "store-s3", "wal", "gate", "cli", "mcp", "sdk"]) {
+      const distDir = join(pkgsDir, pkg, "dist");
+      expect(existsSync(distDir)).toBe(true);
+      const files = readdirSync(distDir, { recursive: true })
+        .map((f) => String(f))
+        .filter((f) => f.endsWith(".d.ts"));
+      expect(files.length).toBeGreaterThan(0);
+      for (const file of files) {
+        const content = readFileSync(join(distDir, file), "utf8");
+        for (const match of content.matchAll(specRe)) {
+          const spec = match[1] ?? "";
+          expect(/\.(?:js|mjs|cjs)$/.test(spec)).toBe(true);
+        }
+      }
+    }
+  });
+});
```

---

### Final Verification & Close-out Shell Runner

Run after applying **Parts 1/4 .. 4/4**:

```bash
# 1. Build dist bundles so dist-qa tests inspect fresh artifacts
bun run build

# 2. Run full suite (expect red on all open / unfixed QA findings!)
bun test

# 3. Move ONLY test-verified resolved findings from qa/findings/ into qa/findings/closed/
mkdir -p qa/findings/closed

close_if_green() {
  local slug="$1" file="$2" filter="$3"
  [ -d "qa/findings/$slug" ] || return 0
  if bun test "$file" -t "$filter" >/dev/null 2>&1; then
    if git ls-files --error-unmatch "qa/findings/$slug" >/dev/null 2>&1; then
      git mv "qa/findings/$slug" "qa/findings/closed/$slug"
    else
      mv "qa/findings/$slug" "qa/findings/closed/$slug"
    fi
    echo "CLOSED: $slug"
  else
    echo "OPEN (RED): $slug"
  fi
}

close_if_green bare-delta-scope-laundering          packages/sdk/tests/e2e-shop-walkthrough.test.ts "VSIG-012"
close_if_green bulk-tombstone-collapse-missing      packages/codec/tests/diff-framer-qa.test.ts       "CODEC-016"
close_if_green df-mcp-uncaught-driver-store-500     packages/mcp/tests/mcp.e2e.test.ts                "MCP-005"
close_if_green have-self-heal-cas-shortcut          packages/sdk/tests/engine-hooks.test.ts           "MERKLE-004"
close_if_green hb-sqlite-mcp-http-silent-noop       packages/cli/tests/cli.test.ts                    "E2E-SQLITE-003"
close_if_green intent-filename-poisoning            packages/store/tests/store-intent-qa.test.ts      "STORE-006"
close_if_green mcp-gate-progress-heartbeats-missing packages/mcp/tests/stdio.test.ts                  "MCP-006"
close_if_green occ-cas-lost-update                  packages/sdk/tests/e2e-shop-walkthrough.test.ts "WAL-005"
close_if_green opid-arg-mismatch-replay             packages/sdk/tests/e2e-shop-walkthrough.test.ts "WAL-004"
close_if_green progress-fd-ebadf-crash              packages/cli/tests/cli.test.ts                    "CLI-004"
close_if_green repair-token-full-anchor             packages/sdk/tests/e2e-shop-walkthrough.test.ts "MERKLE-005"
close_if_green sp-mcp-jsonrpc-version-unvalidated   packages/mcp/tests/rpc-http.test.ts               "MCP-004"
close_if_green sp-mcp-opid-replay-no-guard          packages/mcp/tests/mcp.e2e.test.ts                "MCP-007"
close_if_green sp-sync-budget-unsafe-integers       packages/mcp/tests/mapper.test.ts                 "MCP-004"
close_if_green stateful-sqlite-stateless-txrev-bypass packages/cli/tests/cli.test.ts                  "E2E-SQLITE-002"
close_if_green tb-dts-node16-resolution             packages/sdk/tests/dist-qa.test.ts                "DIST-010"
close_if_green tb-empty-dist-bundles                packages/sdk/tests/dist-qa.test.ts                "DIST-009"
close_if_green tb-fields-null-typeerror             packages/codec/tests/diff-framer-qa.test.ts       "CODEC-013"
close_if_green tb-have-mismatch-no-selfheal         packages/sdk/tests/e2e-shop-walkthrough.test.ts "MERKLE-004"
close_if_green tb-memorybaselinering-doc-api-mismatch packages/codec/tests/cbor-hash-ring.test.ts   "DAG-007"
close_if_green window-reveal-displacement           packages/codec/tests/diff-framer-qa.test.ts       "CODEC-015"
close_if_green windowed-unchanged-hop-frame         packages/codec/tests/diff-framer-qa.test.ts       "CODEC-014"

if bun test packages/mcp/tests/mcp.e2e.test.ts -t "MCP-002" >/dev/null 2>&1 \
   && bun test packages/mcp/tests/mcp.e2e.test.ts -t "MCP-007" >/dev/null 2>&1; then
  close_if_green mcp-http-replica-desync packages/mcp/tests/mcp.e2e.test.ts "MCP-007"
else
  echo "OPEN (RED - MCP-002 failing): mcp-http-replica-desync"
fi

# 4. List what remains open in qa/findings/
ls -1 qa/findings | grep -vE '^(closed|SUMMARY\.md|regression-sweep-2026-12-14\.md)$'
```

*(Note on `progress-fd-ebadf-crash`: in Step 3 above, `CLI-004` also gained `progress-fd-huge-oom-sigkill` inside the same `it` block. If `CLI-004` fails because of the huge-fd check before you fix huge-fd validation, split huge-fd into `CLI-007` or move `progress-fd-ebadf-crash` using the Part 1/4 snapshot before applying Part 2/4.)*

