import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { bindEntityPolicy } from "@dyffr/codec";
import {
  type AxisFlags,
  DyffrDomainError,
  type EntityRecord,
  type MutateOutcome,
  PROTOCOL_VERSION,
  type StoreBundle,
  type TransportInvocationInput,
  ViewSigError,
} from "@dyffr/contracts";
import { createMemoryStore } from "@dyffr/store";
import { parseToken } from "@dyffr/viewsig";
import { EmptyFilterSchema, type IdArgs, IdArgsSchema, expectRejection } from "../../../scripts/test-helpers";
import { withTempDir } from "../../../scripts/test-invariants";
import { Store, dyffr } from "../src/index";
import { executeCommittedMutate } from "../src/mutate-execute.core";
import type { DriverFetchResult, MutateExecuteEnv, MutateHandlerDef } from "../src/sdk.types";
import { TEST_CRYPTO, TEST_IDENTITY, makeAccessorStub, makeCodecHarness, makePipelineCtx } from "./fixtures";

const GadgetPolicy = bindEntityPolicy<EntityRecord>("Gadget", { key: "id", volatile: ["rev"], secret: ["pin"] });
const { codec: gadgetCodec } = makeCodecHarness(GadgetPolicy, "putGadget");

const GADGET_A = { id: "g-1", zone: "east", pin: "1111", rev: "r1" };
const GADGET_B = { id: "g-2", zone: "west", pin: "2222", rev: "r1" };
const GADGET_C = { id: "g-3", zone: "north", pin: "3333", rev: "r4" };

const walCaps = { baseline: true, merkle: true, wal: true, gate: true };
const noWalCaps = { baseline: true, merkle: true, wal: false, gate: true };

interface GadgetEnv {
  readonly env: MutateExecuteEnv<EntityRecord, IdArgs>;
  readonly store: StoreBundle;
  setFetch(next: DriverFetchResult<EntityRecord>): void;
}

interface GadgetEnvOptions {
  readonly caps?: TransportCaps;
  readonly sync?: AxisFlags;
  readonly reconcile?: MutateHandlerDef<EntityRecord, IdArgs>["reconcile"];
}

type TransportCaps = { readonly baseline: boolean; readonly merkle: boolean; readonly wal: boolean; readonly gate: boolean };

function gadgetInput(sync: AxisFlags = {}): TransportInvocationInput {
  return { command: "putGadget", args: { id: "g-1" }, sync, traceId: "tr-gadget" };
}

function makeEnv(run: MutateHandlerDef<EntityRecord, IdArgs>["run"], opts: GadgetEnvOptions = {}): GadgetEnv {
  const store: StoreBundle = createMemoryStore();
  const stub = makeAccessorStub(GadgetPolicy, { entities: [GADGET_B], cas: "v7" });
  const ctx = makePipelineCtx(GadgetPolicy, "gadgets", { store, identity: { principal: "p-gadget", scope: "ops" } });
  const env: MutateExecuteEnv<EntityRecord, IdArgs> = {
    ctx,
    def: {
      args: IdArgsSchema,
      readScope: "gscope",
      writeScope: () => ({}),
      targetKey: (a: IdArgs) => a.id,
      run,
      reconcile: opts.reconcile,
    },
    queryAcc: stub.acc,
    codec: gadgetCodec,
    crypto: TEST_CRYPTO,
    args: { id: "g-1" },
    scope: "gscope",
    readFilters: {},
    ifTok: null,
    prevEntry: null,
    input: gadgetInput(opts.sync),
    caps: opts.caps ?? noWalCaps,
  };
  return { env, store, setFetch: stub.setFetch };
}

const commit = (cas: string, entities?: readonly EntityRecord[]): MutateOutcome => ({ kind: "committed", cas, entities });

describe("sdk direct mutate execution", () => {
  test("commits, renders a snapshot frame, and persists a projected baseline", async () => {
    const f = makeEnv(async () => commit("v2", [{ id: "g-1", zone: "east", pin: "1111", rev: "r2" }]));
    const res = await executeCommittedMutate(f.env);
    expect(res.outcome).toBe("OK");
    expect(res.exitCode).toBe(0);
    expect(res.frame?.kind).toBe("snapshot");
    expect(res.frame?.token ?? "").toContain("/");
    const digest = gadgetCodec.hashState(PROTOCOL_VERSION, [{ id: "g-1", zone: "east", pin: "1111", rev: "r2" }]);
    const entry = await f.store.baselines.getBaseline(PROTOCOL_VERSION, "gscope", digest);
    expect(entry?.cas).toBe("v2");
    expect(entry?.entities.length).toBe(1);
  });

  test("returns frameless conflicts and error/ambiguous outcomes verbatim", async () => {
    const conflict = await executeCommittedMutate(makeEnv(async () => ({ kind: "cas_conflict" })).env);
    expect(conflict.outcome).toBe("CONFLICT");
    expect(conflict.exitCode).toBe(4);
    expect(conflict.error?.code).toBe("CAS_CONFLICT");
    expect(conflict.frame).toBe(undefined);
    const divergence = await executeCommittedMutate(
      makeEnv(async () => ({ kind: "cas_conflict", actualCas: "v9", entities: [GADGET_A] })).env,
    );
    expect(divergence.error?.code).toBe("CAS_CONFLICT");
    expect(divergence.error?.actual).toBe("v9");
    expect(divergence.frame?.kind).toBe("snapshot");
    const rejected = await executeCommittedMutate(
      makeEnv(async () => ({ kind: "rejected", code: "NOT_FOUND", message: "gadget gone", retryable: false })).env,
    );
    expect(rejected.outcome).toBe("ERROR");
    expect(rejected.exitCode).toBe(1);
    expect(rejected.error?.code).toBe("NOT_FOUND");
    expect(rejected.error?.retryable).toBe(false);
    const ambiguous = await executeCommittedMutate(
      makeEnv(async () => ({ kind: "ambiguous", message: "backend vanished" }), { sync: { opId: "op-amb-9" } }).env,
    );
    expect(ambiguous.outcome).toBe("AMBIGUOUS_COMMIT");
    expect(ambiguous.exitCode).toBe(6);
    expect(ambiguous.frame?.text ?? "").toBe("?! op-amb-9");
    expect(ambiguous.frame?.kind).toBe("ambiguous");
    expect(ambiguous.error?.op_id).toBe("op-amb-9");
    expect(ambiguous.error?.hint ?? "").toBe("backend vanished");
  });

  test("refetches entities when the mutation omits them and adopts the driver CAS", async () => {
    const f = makeEnv(async () => commit(""));
    f.setFetch({ entities: [GADGET_C], cas: "v8" });
    const res = await executeCommittedMutate(f.env);
    expect(res.outcome).toBe("OK");
    expect(res.renderEntities?.length).toBe(1);
    const digest = gadgetCodec.hashState(PROTOCOL_VERSION, [GADGET_C]);
    const entry = await f.store.baselines.getBaseline(PROTOCOL_VERSION, "gscope", digest);
    expect(entry?.cas).toBe("v8");
  });

  test("fails closed when NotModified leaves no CAS for the post-mutation frame", async () => {
    const f = makeEnv(async () => commit(""));
    f.setFetch({ notModified: true });
    const err = await expectRejection(() => executeCommittedMutate(f.env));
    expect(err instanceof DyffrDomainError).toBe(true);
    expect((err as DyffrDomainError).code).toBe("INVALID_STATE");
  });

  test("merges known fields into existing scope metadata after a fielded frame", async () => {
    const f = makeEnv(async () => commit("v3", [GADGET_A]), { sync: { fields: ["id", "zone"] } });
    await f.store.baselines.putScopeMeta(PROTOCOL_VERSION, "gscope", {
      scope: "gscope",
      command: "putGadget",
      canonical_filters: {},
      authz_identity: "auth-g",
      schema_hash: gadgetCodec.schemaHash,
      known_fields: { dOld: ["zone"] },
    });
    const res = await executeCommittedMutate(f.env);
    expect(res.outcome).toBe("OK");
    const meta = await f.store.baselines.getScopeMeta(PROTOCOL_VERSION, "gscope");
    expect(meta?.command).toBe("putGadget");
    const known = meta?.known_fields ?? {};
    expect(Object.keys(known).length).toBeGreaterThan(1);
    expect(known["dOld"]).toStrictEqual(["zone"]);
  });
});

describe("sdk WAL-backed mutate execution", () => {
  test("[AXIOM-001] reconciles an expired pending intent into a committed frame", async () => {
    const f = makeEnv(async () => commit("v5", [GADGET_A]), {
      reconcile: async () => ({ entities: [GADGET_B], cas: "v6" }),
      caps: walCaps,
      sync: { opId: "op-wal-1" },
    });
    const intents = f.store.intents;
    if (intents === null) throw new TypeError("memory intents required");
    const inserted = await intents.putIntentPending({
      protocolVer: PROTOCOL_VERSION,
      scope: "gscope",
      opId: "op-wal-1",
      status: "PENDING",
      expectedCas: null,
      leaseExpiresAtMs: Date.now() - 1000,
    });
    expect(inserted).toBe(true);
    const res = await executeCommittedMutate(f.env);
    expect(res.outcome).toBe("OK");
    expect(res.exitCode).toBe(0);
    expect((res.frame?.token ?? "").length).toBeGreaterThan(0);
    const rec = await intents.getIntent(PROTOCOL_VERSION, "gscope", "op-wal-1");
    expect(rec?.status).toBe("COMMITTED");
  });

  test("rejects op-id reuse with a different expected CAS", async () => {
    const f = makeEnv(async () => commit("v5", [GADGET_A]), { caps: walCaps, sync: { opId: "op-wal-2" } });
    const intents = f.store.intents;
    if (intents === null) throw new TypeError("memory intents required");
    await intents.putIntentPending({
      protocolVer: PROTOCOL_VERSION,
      scope: "gscope",
      opId: "op-wal-2",
      status: "PENDING",
      expectedCas: "v1",
      leaseExpiresAtMs: Date.now() + 60_000,
    });
    const res = await executeCommittedMutate(f.env);
    expect(res.outcome).toBe("ERROR");
    expect(res.exitCode).toBe(1);
    expect(res.error?.code).toBe("OP_ID_CONFLICT");
    expect(res.error?.retryable).toBe(false);
  });

  test("marks crashed executions as ambiguous with an op-id frame", async () => {
    const f = makeEnv(
      async () => {
        throw new Error("driver crash");
      },
      { caps: walCaps, sync: { opId: "op-wal-3" } },
    );
    const res = await executeCommittedMutate(f.env);
    expect(res.outcome).toBe("AMBIGUOUS_COMMIT");
    expect(res.exitCode).toBe(6);
    expect(res.frame?.text ?? "").toBe("?! op-wal-3");
    expect(res.error?.hint ?? "").toBe("reconcile or cold read");
    expect(res.error?.retryable).toBe(false);
  });

  test("[WAL-007] driver-thrown CAS_CONFLICT maps to ABORTED intent and retryable exit-4 CONFLICT instead of AMBIGUOUS_COMMIT", async () => {
    const prevEntities = [GADGET_A, GADGET_B];
    const throwCases = [
      [
        "op-drv-cas-vsig",
        () => {
          throw new ViewSigError("CAS_CONFLICT", "cas mismatch", { details: { expected: "v1", actual: "v2" } });
        },
      ],
      [
        "op-drv-cas-err",
        () => {
          const err = new Error("cas") as Error & { code: string; actual: string };
          err.code = "CAS_CONFLICT";
          err.actual = "v2";
          throw err;
        },
      ],
    ] as const;
    for (const [opId, runFn] of throwCases) {
      const f = makeEnv(runFn, { caps: walCaps, sync: { opId } });
      f.setFetch({ entities: [{ ...GADGET_A, zone: "west" }, GADGET_B], cas: "v2" });
      const res = await executeCommittedMutate(f.env);
      expect(res.outcome).toBe("CONFLICT");
      expect(res.exitCode).toBe(4);
      expect(res.error?.code).toBe("CAS_CONFLICT");
      expect(res.error?.retryable).toBe(true);
      const rec = await f.store.intents?.getIntent(PROTOCOL_VERSION, "gscope", opId);
      expect(rec?.status).toBe("ABORTED");
    }

    await withTempDir(async (dir) => {
      let liveCas = "v1";
      let liveRow = { ...GADGET_A };
      const drvStore = Store.fs({ binName: "drv-cas-app", cacheDir: join(dir, "c"), stateDir: join(dir, "s") });
      const drvApp = dyffr
        .app({ name: "drv-cas-app", version: PROTOCOL_VERSION, store: drvStore })
        .authz(async () => TEST_IDENTITY)
        .entity(GadgetPolicy)
        .query("gadgets", { filters: EmptyFilterSchema, fetch: async () => ({ entities: [liveRow, GADGET_B], cas: liveCas }) })
        .mutate("putGadget", {
          args: IdArgsSchema,
          readScope: "gadgets",
          writeScope: () => ({ zone: "north" }),
          targetKey: (a: IdArgs) => a.id,
          requireOpId: true,
          run: async () => {
            throw Object.assign(new Error("etag mismatch"), { code: "CAS_CONFLICT", actual: liveCas });
          },
        });
      const read1 = await drvApp.invoke({ command: "gadgets", args: {}, sync: { fields: ["zone"] }, traceId: "drv-r1" });
      liveCas = "v2";
      liveRow = { ...liveRow, zone: "south" };
      const clash = await drvApp.invoke({
        command: "putGadget",
        args: { id: "g-1" },
        sync: { ifState: read1.frame?.token ?? "", opId: "op-drv-e2e" },
        traceId: "drv-c1",
      });
      expect(clash.outcome === "CONFLICT" && clash.exitCode === 4).toBe(true);
      expect(clash.error?.code === "CAS_CONFLICT" && clash.error?.retryable === true).toBe(true);
      expect(clash.error?.expected === "v1" && clash.error?.actual === "v2").toBe(true);
      expect(clash.frame?.kind === "delta" && (clash.frame?.text ?? "").includes("~ g-1 /zone:")).toBe(true);
      expect(prevEntities.length).toBe(2);
    });
  });

  test("[SDK-004] post-commit frame with ViewSig baseline emits bounded delta without full snapshot bloat", async () => {
    const prevEntities = [GADGET_A, GADGET_B];
    const s1 = gadgetCodec.hashState(PROTOCOL_VERSION, prevEntities);
    const framedPrev = gadgetCodec.frame({
      scope: "gscope",
      prev: null,
      curr: { state: s1, cas: "v1", entities: prevEntities },
      view: { fields: ["zone"], budget: 1 },
    });
    const tok = parseToken(framedPrev.token ?? "");
    const nextA = { ...GADGET_A, zone: "south", rev: "r2" };
    const f = makeEnv(async () => commit("v2", [nextA, GADGET_B]), { sync: { ifState: framedPrev.token ?? "" } });
    const prevEntry = { protocolVer: PROTOCOL_VERSION, scope: "gscope", stateDigest: s1, cas: "v1", entities: prevEntities };
    await f.store.baselines.putBaseline(prevEntry);
    await f.store.baselines.putScopeMeta(PROTOCOL_VERSION, "gscope", {
      scope: "gscope",
      command: "putGadget",
      canonical_filters: {},
      authz_identity: "auth-g",
      schema_hash: gadgetCodec.schemaHash,
      known_fields: tok.viewSig?.fieldsTag?.startsWith("d") ? { [tok.viewSig.fieldsTag.slice(1)]: ["zone"] } : {},
    });
    const res = await executeCommittedMutate({
      ...f.env,
      ifTok: tok,
      prevEntry,
    });
    expect(res.outcome).toBe("OK");
    expect(res.frame?.kind).toBe("delta");
    expect(res.frame?.text ?? "").toContain("~ g-1 /zone:");
    expect(res.frame?.text ?? "").not.toContain("+ g-2");

    let appCas = "v1";
    let appRow = { ...GADGET_A };
    const app = dyffr
      .app({ name: "vsig-exec-e2e", version: PROTOCOL_VERSION, store: createMemoryStore() })
      .authz(async () => TEST_IDENTITY)
      .entity(GadgetPolicy)
      .query("gadgets", { filters: EmptyFilterSchema, fetch: async () => ({ entities: [appRow, GADGET_B], cas: appCas }) })
      .mutate("putGadget", {
        args: IdArgsSchema,
        readScope: "gadgets",
        writeScope: () => ({ zone: "south" }),
        targetKey: (a: IdArgs) => a.id,
        requireOpId: true,
        run: async () => {
          appCas = "v2";
          appRow = { ...appRow, zone: "south" };
          return { kind: "committed", cas: appCas, entities: [appRow, GADGET_B] };
        },
      });
    const q = await app.invoke({ command: "gadgets", args: {}, sync: { fields: ["zone"], budget: 1, format: "compact" }, traceId: "vs1" });
    const mut = await app.invoke({
      command: "putGadget",
      args: { id: "g-1" },
      sync: { ifState: q.frame?.token ?? "", opId: "op-vsig-e2e" },
      traceId: "vs2",
    });
    expect(mut.outcome === "OK" && mut.frame?.kind === "delta").toBe(true);
    expect(mut.frame?.text).toContain("~ g-1 /zone:");
    expect(mut.frame?.text).not.toContain("+ g-2");
    expect(mut.frame?.text).not.toContain("pin=");
    expect(parseToken(mut.frame?.token ?? "").viewSig?.fieldsTag).toBe(parseToken(q.frame?.token ?? "").viewSig?.fieldsTag);
    expect(parseToken(mut.frame?.token ?? "").viewSig?.cutKey).toBe("g-1");
  });
});
