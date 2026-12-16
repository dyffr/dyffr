import { describe, expect, test } from "bun:test";
import { bindEntityPolicy } from "@dyffr/codec";
import {
  type EntityRecord,
  PROTOCOL_VERSION,
  type StoreBundle,
  type TransportCapabilities,
  type TransportInvocationInput,
} from "@dyffr/contracts";
import { computeAttestation } from "@dyffr/merkle";
import { createMemoryStore } from "@dyffr/store";
import { createFieldsRegistry } from "@dyffr/viewsig";
import { EmptyFilterSchema, IdArgsSchema, unwrapStep } from "../../../scripts/test-helpers";
import { dyffr } from "../src/index";
import {
  buildPrevInput,
  loadPrevEntry,
  normalizeCanonicalJson,
  parseHaveToken,
  parseSinceToken,
  resolvePipelineCrypto,
  resolveRepairFrameEntities,
  tryFastUnchangedEligible,
  validateAxisCapabilities,
} from "../src/query-pipeline.core";
import { handleNotModifiedQuery, persistQueryMetaAndBaseline, shouldForceSnapshot } from "../src/query-steps.core";
import type { QueryHandlerDef } from "../src/sdk.types";
import { TEST_CRYPTO, TEST_IDENTITY, makeCodecHarness, makePipelineCtx } from "./fixtures";

const SamplePolicy = bindEntityPolicy<EntityRecord>("Sample", { key: "id", noise: ["tag"] });
const { codec: sampleCodec, scope: sampleScope, tokenFor, baselineFor } = makeCodecHarness(SamplePolicy, "samples");
const SAMPLE_A = { id: "s-1", region: "eu", tag: "x1" };
const SAMPLE_B = { id: "s-2", region: "us", tag: "x2" };

const sampleCtx = (store?: StoreBundle) => makePipelineCtx(SamplePolicy, "samples", ...(store === undefined ? [] : ([{ store }] as const)));

function sampleInput(sync: TransportInvocationInput["sync"] = {}): TransportInvocationInput {
  return { command: "samples", args: {}, sync, traceId: "tr-sample" };
}

const fullCaps: TransportCapabilities = { baseline: true, merkle: true, wal: true, gate: true };

describe("sdk query pipeline helpers", () => {
  test("[AXIOM-004] validateAxisCapabilities reports disabled and misapplied axis flags", () => {
    const disabled = validateAxisCapabilities(
      { baseline: false, merkle: true, wal: true, gate: true },
      "query",
      sampleInput({ since: "ignored" }),
    );
    expect(disabled?.outcome).toBe("ERROR");
    expect(disabled?.exitCode).toBe(1);
    expect(disabled?.error?.code).toBe("CAPABILITY_DISABLED");
    expect(disabled?.error?.hint ?? "").toContain("--since disabled");
    const misapplied = validateAxisCapabilities(fullCaps, "mutate", sampleInput({ since: "ignored" }));
    expect(misapplied?.error?.code).toBe("AXIS_VIOLATION");
    expect(misapplied?.error?.hint ?? "").toContain("Baseline flags invalid");
    const intentOnRead = validateAxisCapabilities(fullCaps, "query", sampleInput({ ifState: "aa:bb", opId: "op-x", plan: true }));
    expect(intentOnRead?.error?.code).toBe("AXIS_VIOLATION");
    expect(intentOnRead?.error?.hint ?? "").toContain("Intent/gate flags invalid");
    expect(validateAxisCapabilities(fullCaps, "query", sampleInput())).toBe(null);
  });

  test("resolvePipelineCrypto prefers codec crypto then store crypto", () => {
    const store = createMemoryStore();
    expect(resolvePipelineCrypto({ ...sampleCtx(store), config: { ...sampleCtx(store).config, codec: { crypto: TEST_CRYPTO } } })).toBe(
      TEST_CRYPTO,
    );
    expect(resolvePipelineCrypto(sampleCtx(store))).toBe(store.crypto);
  });

  test("normalizeCanonicalJson strips undefined values", () => {
    expect(normalizeCanonicalJson({ keep: "v", nested: { deep: 2 }, drop: undefined })).toStrictEqual({ keep: "v", nested: { deep: 2 } });
  });

  test("tryFastUnchangedEligible gates on scope, token, and have presence", () => {
    const tok = tokenFor([SAMPLE_A], "v1");
    expect(tryFastUnchangedEligible(sampleCodec, sampleScope, tok, false, sampleInput(), {})).toBe(false);
    expect(tryFastUnchangedEligible(sampleCodec, sampleScope, null, true, sampleInput(), {})).toBe(false);
    expect(tryFastUnchangedEligible(sampleCodec, sampleScope, tok, true, sampleInput({ have: "abcdef01:3" }), {})).toBe(false);
    expect(tryFastUnchangedEligible(sampleCodec, sampleScope, tok, true, sampleInput(), {})).toBe(true);
  });

  test("loadPrevEntry uses fetchBaseline hooks then falls back to the store", async () => {
    const tok = tokenFor([SAMPLE_A, SAMPLE_B], "v2");
    const hooked: QueryHandlerDef<EntityRecord, EntityRecord> = {
      filters: EmptyFilterSchema,
      fetch: async () => ({ entities: [SAMPLE_A], cas: "v2" }),
      fetchBaseline: async () => [SAMPLE_A, SAMPLE_B],
    };
    const fromHook = await loadPrevEntry(sampleCtx(), hooked, PROTOCOL_VERSION, sampleScope, tok, true);
    expect(fromHook?.cas).toBe("v2");
    expect(fromHook?.entities.length).toBe(2);
    expect(fromHook?.stateDigest).toBe(tok.state);
    const hookedEmpty: QueryHandlerDef<EntityRecord, EntityRecord> = { ...hooked, fetchBaseline: async () => null };
    expect(await loadPrevEntry(sampleCtx(), hookedEmpty, PROTOCOL_VERSION, sampleScope, tok, true)).toBe(null);
    expect(await loadPrevEntry(sampleCtx(), hooked, PROTOCOL_VERSION, sampleScope, tok, false)).toBe(null);
    expect(await loadPrevEntry(sampleCtx(), { ...hooked, fetchBaseline: undefined }, PROTOCOL_VERSION, sampleScope, tok, true)).toBe(null);
  });

  test("loadPrevEntry reads through the store baseline cache", async () => {
    const tok = tokenFor([SAMPLE_A], "v3");
    const store = createMemoryStore();
    await store.baselines.putBaseline(baselineFor([SAMPLE_A], "v3"));
    const plain: QueryHandlerDef<EntityRecord, EntityRecord> = {
      filters: EmptyFilterSchema,
      fetch: async () => ({ entities: [SAMPLE_A], cas: "v3" }),
    };
    const entry = await loadPrevEntry(sampleCtx(store), plain, PROTOCOL_VERSION, sampleScope, tok, true);
    expect(entry?.cas).toBe("v3");
    expect(entry?.entities).toStrictEqual([SAMPLE_A]);
  });

  test("parseSinceToken and parseHaveToken reject malformed payloads", () => {
    const badSince = parseSinceToken(sampleInput({ since: "nope" }));
    expect(badSince.error?.error?.code).toBe("INVALID_TOKEN");
    expect(badSince.error?.error?.hint ?? "").toContain("--since");
    expect(unwrapStep(parseSinceToken(sampleInput()))).toBe(null);
    const goodHave = parseHaveToken(sampleInput({ have: "abcdef01:3" }));
    expect(unwrapStep(goodHave)?.root).toBe("abcdef01");
    expect(unwrapStep(goodHave)?.count).toBe(3);
    const badHave = parseHaveToken(sampleInput({ have: "broken" }));
    expect(badHave.error?.error?.code).toBe("INVALID_ATTESTATION");
  });

  test("buildPrevInput maps baseline plus token into frame prev input", () => {
    const prev = baselineFor([SAMPLE_A], "v1");
    const tok = tokenFor([SAMPLE_A], "v1", { after: "s-1" });
    const built = buildPrevInput(prev, tok);
    expect(built?.state).toBe(prev.stateDigest);
    expect(built?.cas).toBe("v1");
    expect(built?.viewSig?.afterKey).toBe("s-1");
    expect(built?.alreadyProjected).toBe(true);
    expect(buildPrevInput(null, tok)).toBe(null);
    expect(buildPrevInput(prev, null)).toBe(null);
  });

  test("resolveRepairFrameEntities narrows to the repair subtree", () => {
    const entities = [SAMPLE_A, SAMPLE_B];
    expect(resolveRepairFrameEntities(PROTOCOL_VERSION, SamplePolicy, entities, TEST_CRYPTO, undefined, "s-1", true)).toStrictEqual([
      SAMPLE_A,
    ]);
    expect(resolveRepairFrameEntities(PROTOCOL_VERSION, SamplePolicy, entities, TEST_CRYPTO, undefined, undefined, true)).toStrictEqual(
      entities,
    );
    expect(resolveRepairFrameEntities(PROTOCOL_VERSION, SamplePolicy, entities, TEST_CRYPTO, undefined, "s-1", false)).toStrictEqual(
      entities,
    );
  });
});

describe("sdk query snapshot decisions", () => {
  test("forces snapshot when the fields tag cannot be resolved from the registry", () => {
    const tok = tokenFor([SAMPLE_A], "v1", { fields: ["id", "region"] });
    expect(tok.viewSig?.fieldsTag?.charAt(0)).toBe("d");
    const emptyRegistry = createFieldsRegistry(undefined);
    expect(shouldForceSnapshot(sampleCtx(), sampleCodec, null, tok, true, null, emptyRegistry, undefined)).toBe(true);
  });

  test("does not force snapshot for plain tokens without attestation", () => {
    const tok = tokenFor([SAMPLE_A], "v1");
    const registry = createFieldsRegistry(undefined);
    expect(shouldForceSnapshot(sampleCtx(), sampleCodec, null, tok, true, null, registry, undefined)).toBe(false);
    expect(shouldForceSnapshot(sampleCtx(), sampleCodec, null, tok, false, null, registry, undefined)).toBe(true);
  });

  test("[MERKLE-002] verifies have attestations against the cached baseline slice", () => {
    const tok = tokenFor([SAMPLE_A, SAMPLE_B], "v1");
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
    const tok = tokenFor([SAMPLE_A], "v1");
    const fast = await handleNotModifiedQuery(
      sampleCtx(),
      sampleCodec,
      sampleScope,
      tok,
      null,
      true,
      {},
      "tr-nm",
      null,
      createFieldsRegistry(undefined),
    );
    expect(fast.outcome).toBe("OK");
    expect(fast.exitCode).toBe(0);
    expect(fast.frame?.kind).toBe("unchanged");
    expect(fast.frame?.text).toBe("=");
  });

  test("persistQueryMetaAndBaseline records baseline and merges known fields", async () => {
    const store = createMemoryStore();
    const entities = [SAMPLE_A];
    const currState = sampleCodec.hashState(PROTOCOL_VERSION, entities);
    await persistQueryMetaAndBaseline({
      ctx: sampleCtx(store),
      scope: sampleScope,
      command: "samples",
      filters: {},
      authzId: "authz-digest",
      schemaHash: sampleCodec.schemaHash,
      currState,
      cas: "v5",
      entities,
      crypto: TEST_CRYPTO,
      meta: null,
      fieldsEntry: ["dAb2", ["id", "region"]],
    });
    const entry = await store.baselines.getBaseline(PROTOCOL_VERSION, sampleScope, currState);
    expect(entry?.cas).toBe("v5");
    const meta = await store.baselines.getScopeMeta(PROTOCOL_VERSION, sampleScope);
    expect(meta?.command).toBe("samples");
    expect(meta?.known_fields?.["dAb2"]).toStrictEqual(["id", "region"]);
    expect(meta?.authz_identity).toBe("authz-digest");
  });

  test("[SDK-006] app.invoke maps non-array sync.fields to structured ERROR instead of throwing uncaught CodecError", async () => {
    const app = dyffr
      .app({ name: "nonarray-fields", version: PROTOCOL_VERSION, store: createMemoryStore() })
      .authz(async () => ({ principal: "p", scope: "s" }))
      .entity(SamplePolicy)
      .query("samples", {
        filters: EmptyFilterSchema,
        fetch: async () => ({ entities: [SAMPLE_A], cas: "v1" }),
      })
      .mutate("patchSample", {
        args: IdArgsSchema,
        readScope: "samples",
        writeScope: () => ({ region: "us" }),
        targetKey: (a) => String(a["id"]),
        run: async () => ({ kind: "committed", cas: "v2", entities: [SAMPLE_A] }),
      });

    for (const badFields of ["region", null, { region: 1 }, [123], 123, true] as const) {
      const badSync = JSON.parse(JSON.stringify({ fields: badFields })) as TransportInvocationInput["sync"];
      const res = await app.invoke({ command: "samples", args: {}, sync: badSync, traceId: "tr-nonarray" });
      expect(res.outcome).toBe("ERROR");
      expect(res.exitCode).toBe(1);
      expect(res.error?.code).toBe("INVALID_ARGS");
    }
    const mutSync = JSON.parse('{"fields":"region"}') as TransportInvocationInput["sync"];
    const mutRes = await app.invoke({ command: "patchSample", args: { id: "s-1" }, sync: mutSync, traceId: "tr-nonarray-m" });
    expect(mutRes.outcome === "ERROR" && mutRes.exitCode === 1).toBe(true);
  });

  test("[VSIG-014] replaying compact percent-encoded cut_key as sync.after does not overlap page boundary", async () => {
    const entities: readonly EntityRecord[] = [
      { id: "a", region: "eu", tag: "1" },
      { id: "b", region: "eu", tag: "2" },
      { id: "slash/key", region: "eu-long-padding-text-to-force-budget", tag: "3" },
      { id: "z", region: "eu-very-long-trailing-payload-padding-so-budget-cuts-at-slash-key-1234567890", tag: "4" },
    ];
    const app = dyffr
      .app({ name: "cut-encode", version: PROTOCOL_VERSION, store: createMemoryStore() })
      .authz(async () => ({ principal: "p", scope: "s" }))
      .entity(SamplePolicy)
      .query("samples", {
        filters: EmptyFilterSchema,
        fetch: async () => ({ entities, cas: "v1" }),
      });
    const p1 = await app.invoke({
      command: "samples",
      args: {},
      sync: { fields: ["region"], budget: 45, format: "compact" },
      traceId: "cut-p1",
    });
    expect(p1.exitCode).toBe(0);
    const tok = p1.frame?.token ?? "";
    expect(tok).toContain("cslash%2Fkey");
    const boundaryLine = (p1.frame?.text ?? "").split("\n").at(-1) ?? "";
    const printedCut = boundaryLine.split(">").at(-1)?.trim() ?? "";
    expect(printedCut).toBe("slash%2Fkey");
    const boundaryAfter = (JSON.parse(p1.frame?.json ?? "{}") as { boundary?: { after?: string } }).boundary?.after ?? "";
    expect(boundaryAfter).toBe("slash/key");

    for (const cursor of [printedCut, boundaryAfter] as const) {
      const p2 = await app.invoke({
        command: "samples",
        args: {},
        sync: { fields: ["region"], after: cursor, format: "json" },
        traceId: `cut-p2-${cursor}`,
      });
      expect(p2.exitCode).toBe(0);
      const ids = (p2.renderEntities ?? []).map((e) => e["id"]);
      expect(ids).toStrictEqual(["z"]);
    }

    const specialEntities: readonly EntityRecord[] = [
      { id: "100%off", region: "eu-long-padding-text-to-force-budget", tag: "1" },
      { id: "z:b~c, d", region: "eu", tag: "2" },
    ];
    const specialApp = dyffr
      .app({ name: "cut-special", version: PROTOCOL_VERSION, store: createMemoryStore() })
      .authz(async () => TEST_IDENTITY)
      .entity(SamplePolicy)
      .query("samples", { filters: EmptyFilterSchema, fetch: async () => ({ entities: specialEntities, cas: "v1" }) });
    const sp1 = await specialApp.invoke({
      command: "samples",
      args: {},
      sync: { fields: ["region"], budget: 32, format: "compact" },
      traceId: "sp1",
    });
    const spCut = (sp1.frame?.text ?? "").split("\n").at(-1)?.split(">").at(-1)?.trim() ?? "";
    const sp2 = await specialApp.invoke({
      command: "samples",
      args: {},
      sync: { fields: ["region"], after: spCut, format: "json" },
      traceId: "sp2",
    });
    expect((sp2.renderEntities ?? []).map((e) => e["id"])).toStrictEqual(["z:b~c, d"]);
  });

  test("[CODEC-018] app.invoke orders entity keys by UTF-8 NFC bytes and fails cleanly on NFC duplicates", async () => {
    let rows: readonly EntityRecord[] = [
      { id: "cafe\u0301-2", region: "nfd", tag: "1" },
      { id: "caf\u00E9-1", region: "nfc", tag: "2" },
    ];
    const app = dyffr
      .app({ name: "nfc-sdk", version: PROTOCOL_VERSION, store: createMemoryStore() })
      .authz(async () => TEST_IDENTITY)
      .entity(SamplePolicy)
      .query("samples", { filters: EmptyFilterSchema, fetch: async () => ({ entities: rows, cas: "v1" }) });
    const ok = await app.invoke({ command: "samples", args: {}, sync: { fields: ["region"], format: "compact" }, traceId: "nfc-ok" });
    expect(ok.outcome).toBe("OK");
    expect((ok.renderEntities ?? []).map((e) => e["id"])).toStrictEqual(["caf\u00E9-1", "cafe\u0301-2"]);
    expect((ok.frame?.text ?? "").indexOf("caf\u00E9-1")).toBeLessThan((ok.frame?.text ?? "").indexOf("cafe\u0301-2"));

    rows = [
      { id: "caf\u00E9", region: "a", tag: "1" },
      { id: "cafe\u0301", region: "b", tag: "2" },
    ];
    const dup = await app.invoke({ command: "samples", args: {}, sync: { fields: ["region"] }, traceId: "nfc-dup" });
    expect(dup.outcome === "ERROR" && dup.exitCode === 1 && dup.error?.code === "INVALID_CBOR").toBe(true);
  });
});
