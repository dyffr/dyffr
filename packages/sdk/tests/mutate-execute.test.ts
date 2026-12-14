import { describe, expect, test } from "bun:test";
import { type CodecInstance, bindEntityPolicy, createCodec } from "@dyffr/codec";
import {
  type AxisFlags,
  DyffrDomainError,
  type EntityRecord,
  type JsonObject,
  type JsonSchemaSpec,
  type MutateOutcome,
  PROTOCOL_VERSION,
  type StandardSchemaResult,
  type StoreBundle,
  type TransportInvocationInput,
  ViewSigError,
  encodeBase64Url,
  encodeUtf8,
} from "@dyffr/contracts";
import { createMemoryStore } from "@dyffr/store";
import { parseToken } from "@dyffr/viewsig";
import { executeCommittedMutate } from "../src/mutate-execute.core";
import type { DriverFetchResult, MutateExecuteEnv, MutateHandlerDef, PipelineContext, RegisteredQueryAccessor } from "../src/sdk.types";

interface GadgetArgs extends EntityRecord {
  readonly id: string;
}

const GadgetArgsSchema: JsonSchemaSpec<GadgetArgs> = {
  type: "object",
  properties: { id: { type: "string" } },
  required: ["id"],
  decode: (v: JsonObject): StandardSchemaResult<GadgetArgs> =>
    typeof v["id"] === "string" && v["id"].length > 0
      ? { value: { id: v["id"] } }
      : { issues: [{ message: "id is required", path: ["id"] }] },
};

const GadgetPolicy = bindEntityPolicy<EntityRecord>("Gadget", { key: "id", volatile: ["rev"], secret: ["pin"] });

const gadgetCrypto = {
  hmac: (value: string, fieldPath?: string): string => `hmac:${encodeBase64Url(encodeUtf8(`g|${fieldPath ?? ""}|${value}`))}`,
  versionId: (value: string): string => `gver:${encodeBase64Url(encodeUtf8(value))}`,
};

const gadgetCodec: CodecInstance<EntityRecord> = createCodec<EntityRecord>(GadgetPolicy, {
  crypto: gadgetCrypto,
  protocolVer: PROTOCOL_VERSION,
});

const GADGET_A = { id: "g-1", zone: "east", pin: "1111", rev: "r1" };
const GADGET_B = { id: "g-2", zone: "west", pin: "2222", rev: "r1" };
const GADGET_C = { id: "g-3", zone: "north", pin: "3333", rev: "r4" };

const walCaps = { baseline: true, merkle: true, wal: true, gate: true };
const noWalCaps = { baseline: true, merkle: true, wal: false, gate: true };

interface GadgetEnv {
  readonly env: MutateExecuteEnv<EntityRecord, GadgetArgs>;
  readonly store: StoreBundle;
  setFetch(next: DriverFetchResult<EntityRecord>): void;
}

interface GadgetEnvOptions {
  readonly caps?: TransportCaps;
  readonly sync?: AxisFlags;
  readonly reconcile?: MutateHandlerDef<EntityRecord, GadgetArgs>["reconcile"];
}

type TransportCaps = { readonly baseline: boolean; readonly merkle: boolean; readonly wal: boolean; readonly gate: boolean };

function gadgetInput(sync: AxisFlags = {}): TransportInvocationInput {
  return { command: "putGadget", args: { id: "g-1" }, sync, traceId: "tr-gadget" };
}

function makeEnv(run: MutateHandlerDef<EntityRecord, GadgetArgs>["run"], opts: GadgetEnvOptions = {}): GadgetEnv {
  const store: StoreBundle = createMemoryStore();
  let fetchResult: DriverFetchResult<EntityRecord> = { entities: [GADGET_B], cas: "v7" };
  const acc: RegisteredQueryAccessor = {
    policy: GadgetPolicy,
    fetch: async () => fetchResult,
    parseFilters: async (raw) => raw,
    hooks: {},
  };
  const ctx: PipelineContext<EntityRecord> = {
    config: { name: "gadgets", version: PROTOCOL_VERSION, store },
    policy: GadgetPolicy,
    authz: async () => ({ principal: "p-gadget", scope: "ops" }),
  };
  const env: MutateExecuteEnv<EntityRecord, GadgetArgs> = {
    ctx,
    def: {
      args: GadgetArgsSchema,
      readScope: "gscope",
      writeScope: () => ({}),
      targetKey: (a: GadgetArgs) => a.id,
      run,
      reconcile: opts.reconcile,
    },
    queryAcc: acc,
    codec: gadgetCodec,
    crypto: gadgetCrypto,
    args: { id: "g-1" },
    scope: "gscope",
    readFilters: {},
    ifTok: null,
    prevEntry: null,
    input: gadgetInput(opts.sync),
    caps: opts.caps ?? noWalCaps,
  };
  return {
    env,
    store,
    setFetch: (next) => {
      fetchResult = next;
    },
  };
}

async function failureOf(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  throw new TypeError("expected promise rejection");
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
    const err = await failureOf(() => executeCommittedMutate(f.env));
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
      const res = await executeCommittedMutate(f.env);
      expect(res.outcome).toBe("CONFLICT");
      expect(res.exitCode).toBe(4);
      expect(res.error?.code).toBe("CAS_CONFLICT");
      expect(res.error?.retryable).toBe(true);
      const rec = await f.store.intents?.getIntent(PROTOCOL_VERSION, "gscope", opId);
      expect(rec?.status).toBe("ABORTED");
    }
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
  });
});
