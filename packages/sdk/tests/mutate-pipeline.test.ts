import { describe, expect, test } from "bun:test";
import { bindEntityPolicy } from "@dyffr/codec";
import {
  type AxisFlags,
  type EntityRecord,
  type JsonObject,
  PROTOCOL_VERSION,
  type ParsedToken,
  type TransportInvocationInput,
  type TransportProgressEvent,
} from "@dyffr/contracts";
import { createMemoryStore } from "@dyffr/store";
import { formatToken, parseToken } from "@dyffr/viewsig";
import { EmptyFilterSchema, type IdArgs, IdArgsSchema, unwrapStep } from "../../../scripts/test-helpers";
import { withTempDir } from "../../../scripts/test-invariants";
import { dyffr } from "../src/index";
import {
  assertTokenScope,
  checkRacyCasPrecondition,
  checkVisibilityAndCas,
  resolveIfToken,
  resolveMutateRequest,
  runGateStep,
  runPlanMode,
} from "../src/mutate-pipeline.core";
import type { MutateHandlerDef, RegisteredQueryAccessor } from "../src/sdk.types";
import { TEST_CRYPTO, TEST_IDENTITY, commitEmpty, makeAccessorStub, makeCodecHarness, makePipelineCtx } from "./fixtures";

const WidgetPolicy = bindEntityPolicy<EntityRecord>("Widget", { key: "id", volatile: ["updatedAt"], secret: ["note"] }, [
  "id",
  "kind",
  "note",
  "updatedAt",
]);
const { codec: widgetCodec, scope: widgetScope, tokenFor, baselineFor } = makeCodecHarness(WidgetPolicy, "putWidget");

const WIDGET_A = { id: "w-1", kind: "alpha", note: "secret-a", updatedAt: "t1" };
const WIDGET_B = { id: "w-2", kind: "beta", note: "secret-b", updatedAt: "t2" };

const makeAcc = () => makeAccessorStub(WidgetPolicy, { entities: [WIDGET_A], cas: "v1" });
const makeCtx = (gateDir?: string) => makePipelineCtx(WidgetPolicy, "widgets", ...(gateDir === undefined ? [] : ([{ gateDir }] as const)));

function widgetInput(sync: AxisFlags = {}, args: JsonObject = { id: "w-1" }): TransportInvocationInput {
  return { command: "putWidget", args, sync, traceId: "tr-widget" };
}

function widgetDef(run: MutateHandlerDef<EntityRecord, IdArgs>["run"], plan?: MutateHandlerDef<EntityRecord, IdArgs>["plan"]) {
  return { args: IdArgsSchema, readScope: "wscope", writeScope: () => ({}), targetKey: (a: IdArgs) => a.id, run, plan };
}

describe("sdk mutate-pipeline gate step", () => {
  test("returns null without --until and when the gate expression is satisfied", async () => {
    await withTempDir(async (dir) => {
      const f = makeAcc();
      expect(await runGateStep(makeCtx(), f.acc, widgetCodec, TEST_CRYPTO, "wscope", {}, "w-1", widgetInput())).toBe(null);
      const progress: TransportProgressEvent[] = [];
      const ok = await runGateStep(
        makeCtx(`${dir}/locks-ok`),
        f.acc,
        widgetCodec,
        TEST_CRYPTO,
        "wscope",
        {},
        "w-1",
        widgetInput({ until: "true", timeoutMs: 200 }),
        (event) => progress.push(event),
      );
      expect(ok).toBe(null);
    });
  });

  test("emits GATE_TIMEOUT frame with progress events once the deadline passes", async () => {
    await withTempDir(async (dir) => {
      const f = makeAcc();
      const progress: TransportProgressEvent[] = [];
      const res = await runGateStep(
        makeCtx(`${dir}/locks-cel`),
        f.acc,
        widgetCodec,
        TEST_CRYPTO,
        "wscope",
        {},
        "w-1",
        widgetInput({ until: "false", timeoutMs: 15 }),
        (event) => progress.push(event),
      );
      expect(res?.outcome).toBe("GATE_TIMEOUT");
      expect(res?.exitCode).toBe(5);
      expect(res?.error?.code).toBe("GATE_TIMEOUT");
      expect(res?.error?.retryable).toBe(true);
      expect(res?.error?.hint ?? "").toContain("Timed out");
      expect(res?.frame?.kind).toBe("snapshot");
      expect(progress.length).toBeGreaterThan(0);
      expect(progress[0]?.message ?? "").toContain("gate poll");
    });
  });

  test("maps GateError to an error result and rethrows non-gate driver failures", async () => {
    await withTempDir(async (dir) => {
      const f = makeAcc();
      const bad = await runGateStep(
        makeCtx(`${dir}/locks-to`),
        f.acc,
        widgetCodec,
        TEST_CRYPTO,
        "wscope",
        {},
        "w-1",
        widgetInput({ until: "===", timeoutMs: 100 }),
      );
      expect(bad?.outcome).toBe("ERROR");
      expect(bad?.exitCode).toBe(1);
      expect(bad?.error?.code).toBe("INVALID_CEL");
      f.setFetch(new TypeError("driver exploded"));
      const rejected = runGateStep(
        makeCtx(`${dir}/locks-throw`),
        f.acc,
        widgetCodec,
        TEST_CRYPTO,
        "wscope",
        {},
        "w-1",
        widgetInput({ until: "true", timeoutMs: 100 }),
      );
      await expect(rejected).rejects.toThrow("driver exploded");
    });
  });
});

describe("sdk live window write guard", () => {
  test("[VSIG-011] priority windows pass in-bound targets and fail closed past the cut key", async () => {
    const f = makeAcc();
    const prioAcc: RegisteredQueryAccessor = { ...f.acc, priority: (e) => (e["kind"] === "alpha" ? 0 : 1) };
    const windowed = tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-1", budget: 1 });
    expect(windowed.viewSig?.afterKey).toBe("w-1");
    f.setFetch({ entities: [WIDGET_A, WIDGET_B], cas: "v1" });
    const inside = await checkVisibilityAndCas(
      makeCtx(),
      prioAcc,
      widgetCodec,
      windowed,
      widgetScope,
      {},
      null,
      "w-2",
      [],
      null,
      widgetInput(),
    );
    expect(inside).toBe(null);
    const hidden = await checkVisibilityAndCas(
      makeCtx(),
      prioAcc,
      widgetCodec,
      windowed,
      widgetScope,
      {},
      null,
      "w-1",
      [],
      null,
      widgetInput(),
    );
    expect(hidden?.outcome).toBe("CONFLICT");
    expect(hidden?.exitCode).toBe(4);
    expect(hidden?.error?.code).toBe("HIDDEN_TARGET");
    const unbound = tokenFor([WIDGET_A], "v1", { after: "w-9" });
    f.setFetch({ entities: [WIDGET_A], cas: "v1" });
    const missing = await checkVisibilityAndCas(
      makeCtx(),
      prioAcc,
      widgetCodec,
      unbound,
      widgetScope,
      {},
      null,
      "w-1",
      [],
      null,
      widgetInput(),
    );
    expect(missing?.error?.code).toBe("CAS_CONFLICT");
  });
});

describe("sdk plan mode", () => {
  test("frames ok, unverified, and stale preconditions", async () => {
    const f = makeAcc();
    const tok = tokenFor([WIDGET_A], "v1");
    f.setFetch({ notModified: true });
    const ok = await runPlanMode(
      widgetDef(commitEmpty),
      { id: "w-1" },
      f.acc,
      widgetCodec,
      tok,
      baselineFor([WIDGET_A], "v1"),
      {},
      "w-1",
      "compact",
    );
    expect(ok.outcome).toBe("OK");
    expect(ok.exitCode).toBe(0);
    expect(ok.frame?.text ?? "").toContain("precond=ok");
    f.setFetch({ entities: [WIDGET_A], cas: "v1" });
    const unverified = await runPlanMode(widgetDef(commitEmpty), { id: "w-1" }, f.acc, widgetCodec, null, null, {}, "w-1", "compact");
    expect(unverified.frame?.text ?? "").toContain("precond=unverified");
    f.setFetch({ entities: [WIDGET_A], cas: "v9" });
    const stale = await runPlanMode(widgetDef(commitEmpty), { id: "w-1" }, f.acc, widgetCodec, tok, null, {}, "w-1", "compact");
    expect(stale.frame?.text ?? "").toContain("precond=stale");
  });
});

describe("sdk mutate request resolution", () => {
  test("rejects invalid args, missing op-id, and unknown read scope", async () => {
    const f = makeAcc();
    const registry = new Map([["wscope", f.acc]]);
    const badArgs = await resolveMutateRequest(widgetDef(commitEmpty), registry, widgetInput({}, {}));
    expect(badArgs.error?.error?.code).toBe("INVALID_ARGS");
    const required: MutateHandlerDef<EntityRecord, IdArgs> = { ...widgetDef(commitEmpty), requireOpId: true };
    const noOpId = await resolveMutateRequest(required, registry, widgetInput());
    expect(noOpId.error?.error?.code).toBe("MISSING_OP_ID");
    expect(noOpId.error?.error?.hint ?? "").toContain("--op-id");
    const unknownScope = await resolveMutateRequest(widgetDef(commitEmpty), new Map(), widgetInput());
    expect(unknownScope.error?.error?.code).toBe("INVALID_POLICY");
    expect(unknownScope.error?.error?.hint ?? "").toContain("wscope");
  });

  test("resolves args and accessor for a well-formed request", async () => {
    const f = makeAcc();
    const registry = new Map([["wscope", f.acc]]);
    const ok = await resolveMutateRequest(widgetDef(commitEmpty), registry, widgetInput({ opId: "op-ok" }));
    expect(unwrapStep(ok)?.args).toStrictEqual({ id: "w-1" });
    expect(unwrapStep(ok)?.queryAcc).toBe(f.acc);
  });

  test("parse and reject --if-state tokens", () => {
    expect(unwrapStep(resolveIfToken(widgetInput()))).toBe(null);
    const tok =
      widgetCodec.frame({
        scope: widgetScope,
        prev: null,
        curr: { state: widgetCodec.hashState(PROTOCOL_VERSION, [WIDGET_A]), cas: "v1", entities: [WIDGET_A] },
        view: {},
      }).token ?? "";
    const parsed = resolveIfToken(widgetInput({ ifState: tok }));
    expect(unwrapStep(parsed)?.cas).toBe("v1");
    expect(unwrapStep(parsed)?.state.length).toBeGreaterThan(0);
    const bad = resolveIfToken(widgetInput({ ifState: "nope" }));
    expect(bad.error?.error?.code).toBe("INVALID_TOKEN");
    expect(bad.error?.outcome).toBe("ERROR");
  });

  test("assertTokenScope passes default scopes and conflicts on unverifiable scopes", async () => {
    const nullScope: ParsedToken = { scope: null, state: "deadbeef", cas: "v1", viewSig: null };
    expect(await assertTokenScope(nullScope, "wscope", {}, "auth-1", "hash-1", async () => null, "tr-scope-1")).toBe(null);
    const foreign: ParsedToken = { scope: "aaaaaaaaaaaaaaaaaaaa", state: "deadbeef", cas: "v1", viewSig: null };
    const conflict = await assertTokenScope(foreign, "wscope", {}, "auth-1", "hash-1", async () => null, "tr-scope-2");
    expect(conflict?.outcome).toBe("CONFLICT");
    expect(conflict?.exitCode).toBe(4);
    expect(conflict?.error?.code).toBe("SCOPE_MISMATCH");
    expect(conflict?.error?.hint ?? "").toContain("metadata");
  });
});

describe("sdk racy CAS, visibility guards, and plan inference", () => {
  const RACY_TOK: ParsedToken = { scope: null, state: "cafe0123", cas: "v1", viewSig: null };

  test("[SDK-003] demands --allow-racy-cas, accepts matching CAS/projected CAS, and reports divergence", async () => {
    const f = makeAcc();
    const needFlag = await checkRacyCasPrecondition(
      makeCtx(),
      f.acc,
      widgetCodec,
      TEST_CRYPTO,
      RACY_TOK,
      widgetScope,
      {},
      null,
      "w-1",
      false,
      widgetInput(),
    );
    expect(needFlag?.error?.code).toBe("RACY_CAS_REQUIRED");
    expect(needFlag?.error?.hint ?? "").toContain("--allow-racy-cas");

    const racyIn = widgetInput({ allowRacyCas: true });
    f.setFetch({ notModified: true });
    expect(
      await checkRacyCasPrecondition(makeCtx(), f.acc, widgetCodec, TEST_CRYPTO, RACY_TOK, widgetScope, {}, null, "w-1", false, racyIn),
    ).toBe(null);
    f.setFetch({ entities: [{ ...WIDGET_A, updatedAt: "t0" }], cas: "v1" });
    expect(
      await checkRacyCasPrecondition(makeCtx(), f.acc, widgetCodec, TEST_CRYPTO, RACY_TOK, widgetScope, {}, null, "w-1", false, racyIn),
    ).toBe(null);
    f.setFetch({ entities: [{ ...WIDGET_A, updatedAt: "t7" }], cas: "v1" });
    expect(
      await checkRacyCasPrecondition(
        makeCtx(),
        f.acc,
        widgetCodec,
        TEST_CRYPTO,
        RACY_TOK,
        widgetScope,
        {},
        baselineFor([WIDGET_A], "v1"),
        "w-1",
        false,
        racyIn,
      ),
    ).toBe(null);

    f.setFetch({ entities: [WIDGET_A], cas: "v2" });
    const moved = await checkRacyCasPrecondition(
      makeCtx(),
      f.acc,
      widgetCodec,
      TEST_CRYPTO,
      RACY_TOK,
      widgetScope,
      {},
      null,
      "w-1",
      false,
      racyIn,
    );
    expect(moved?.error?.code === "CAS_CONFLICT" && moved?.error?.actual === "v2").toBe(true);
    f.setFetch({ entities: [WIDGET_A], cas: "v1" });
    expect(
      (
        await checkRacyCasPrecondition(
          makeCtx(),
          f.acc,
          widgetCodec,
          TEST_CRYPTO,
          RACY_TOK,
          widgetScope,
          {},
          baselineFor([WIDGET_B], "v1"),
          "w-1",
          false,
          racyIn,
        )
      )?.error?.code,
    ).toBe("CAS_CONFLICT");
    f.setFetch({ entities: [{ ...WIDGET_A, kind: "omega" }], cas: "v1" });
    expect(
      (
        await checkRacyCasPrecondition(
          makeCtx(),
          f.acc,
          widgetCodec,
          TEST_CRYPTO,
          RACY_TOK,
          widgetScope,
          {},
          baselineFor([WIDGET_A], "v1"),
          "w-1",
          false,
          racyIn,
        )
      )?.error?.code,
    ).toBe("CAS_CONFLICT");
  });

  test("[VSIG-011] verifies baseline, hook, and live window bounds on visibility checks", async () => {
    const f = makeAcc();
    const plain = tokenFor([WIDGET_A, WIDGET_B], "v1");
    expect(await checkVisibilityAndCas(makeCtx(), f.acc, widgetCodec, plain, widgetScope, {}, null, "w-1", [], null, widgetInput())).toBe(
      null,
    );
    const hooked: RegisteredQueryAccessor = { ...f.acc, hooks: { assertVisibility: async () => true } };
    expect(
      await checkVisibilityAndCas(
        makeCtx(),
        hooked,
        widgetCodec,
        tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-1" }),
        widgetScope,
        {},
        null,
        "w-2",
        [],
        null,
        widgetInput(),
      ),
    ).toBe(null);

    const prev = baselineFor([WIDGET_A, WIDGET_B], "v1");
    expect(
      await checkVisibilityAndCas(
        makeCtx(),
        f.acc,
        widgetCodec,
        tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-1" }),
        widgetScope,
        {},
        prev,
        "w-2",
        [],
        null,
        widgetInput(),
      ),
    ).toBe(null);
    expect(
      (
        await checkVisibilityAndCas(
          makeCtx(),
          f.acc,
          widgetCodec,
          tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-9" }),
          widgetScope,
          {},
          prev,
          "w-2",
          [],
          null,
          widgetInput(),
        )
      )?.error?.code,
    ).toBe("HIDDEN_TARGET");

    const live = [WIDGET_A, WIDGET_B, { id: "w-3", kind: "gamma", note: "secret-c", updatedAt: "t1" }];
    f.setFetch({ entities: live, cas: "v1" });
    expect(
      await checkVisibilityAndCas(
        makeCtx(),
        f.acc,
        widgetCodec,
        tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-1" }),
        widgetScope,
        {},
        null,
        "w-3",
        [],
        null,
        widgetInput(),
      ),
    ).toBe(null);
    f.setFetch({ entities: live, cas: "v2" });
    expect(
      (
        await checkVisibilityAndCas(
          makeCtx(),
          f.acc,
          widgetCodec,
          tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-1" }),
          widgetScope,
          {},
          null,
          "w-3",
          [],
          null,
          widgetInput(),
        )
      )?.error?.code,
    ).toBe("CAS_CONFLICT");
    f.setFetch(new TypeError("driver offline"));
    await expect(
      checkVisibilityAndCas(
        makeCtx(),
        f.acc,
        widgetCodec,
        tokenFor([WIDGET_A, WIDGET_B], "v1", { after: "w-1" }),
        widgetScope,
        {},
        null,
        "w-2",
        [],
        null,
        widgetInput(),
      ),
    ).rejects.toThrow("driver offline");
  });

  test("[VSIG-016] priority window guard obeys (priority, key) order even when lexical key order inverts it", async () => {
    const tskTop = { id: "tsk-001", kind: "night", note: "s1", updatedAt: "t1" };
    const bulkLow = { id: "bulk-01", kind: "day", note: "s2", updatedAt: "t1" };
    const entities = [tskTop, bulkLow];
    const f = makeAccessorStub(WidgetPolicy, { entities, cas: "v1" }, (e) => (e["kind"] === "night" ? 0 : 1));
    const state = widgetCodec.hashState(PROTOCOL_VERSION, entities);
    const base = baselineFor(entities, "v1");
    const cutBulk = parseToken(formatToken({ scope: widgetScope, state, cas: "v1", viewSig: { cutKey: "bulk-01", hop: 0 } }));
    const cutTsk = parseToken(formatToken({ scope: widgetScope, state, cas: "v1", viewSig: { cutKey: "tsk-001", hop: 0 } }));

    for (const prev of [null, base] as const) {
      expect(
        await checkVisibilityAndCas(
          makeCtx(),
          f.acc,
          widgetCodec,
          cutBulk,
          widgetScope,
          {},
          prev,
          "tsk-001",
          [],
          null,
          widgetInput({}, { id: "tsk-001" }),
        ),
      ).toBe(null);
      const blocked = await checkVisibilityAndCas(
        makeCtx(),
        f.acc,
        widgetCodec,
        cutTsk,
        widgetScope,
        {},
        prev,
        "bulk-01",
        [],
        null,
        widgetInput({}, { id: "bulk-01" }),
      );
      expect(blocked?.outcome).toBe("CONFLICT");
      expect(blocked?.error?.code).toBe("HIDDEN_TARGET");
    }

    let runs = 0;
    const taskPolicy = dyffr.bind("Task", { key: "id", volatile: ["updatedAt"], keyedMaps: { loads: "pallet" } });
    const priRows = [
      { id: "tsk-001", shift: "night", status: "open", site: "a", loads: {}, updatedAt: "t1" },
      { id: "bulk-01", shift: "day", status: "open", site: "a", loads: {}, updatedAt: "t1" },
    ];
    const makePriApp = (store: ReturnType<typeof createMemoryStore>) =>
      dyffr
        .app({ name: "pri-e2e", version: PROTOCOL_VERSION, store })
        .authz(async () => TEST_IDENTITY)
        .entity(taskPolicy)
        .query("tasks", {
          filters: EmptyFilterSchema,
          priority: (e) => (e["shift"] === "night" ? 0 : 1),
          fetch: async () => ({ entities: priRows, cas: "v1" }),
        })
        .mutate("updateTask", {
          args: IdArgsSchema,
          readScope: "tasks",
          writeScope: () => ({ status: "done" }),
          targetKey: (a: IdArgs) => a.id,
          requireOpId: true,
          run: async () => {
            runs += 1;
            return { kind: "committed", cas: "v2", entities: priRows };
          },
        });
    const warm = makePriApp(createMemoryStore());
    const cutBulkTok =
      (await warm.invoke({ command: "tasks", args: {}, sync: { fields: ["status", "site", "loads"], budget: 75 }, traceId: "p1" })).frame
        ?.token ?? "";
    const cutTskTok =
      (await warm.invoke({ command: "tasks", args: {}, sync: { fields: ["status", "site", "loads"], budget: 1 }, traceId: "p2" })).frame
        ?.token ?? "";
    for (const targetApp of [warm, makePriApp(createMemoryStore())] as const) {
      const ok = await targetApp.invoke({
        command: "updateTask",
        args: { id: "tsk-001" },
        sync: { ifState: cutBulkTok, opId: `op-pri-ok-${String(runs)}` },
        traceId: "p3",
      });
      expect(ok.exitCode).toBe(0);
      const beforeRuns = runs;
      const hidden = await targetApp.invoke({
        command: "updateTask",
        args: { id: "bulk-01" },
        sync: { ifState: cutTskTok, opId: `op-pri-hid-${String(runs)}` },
        traceId: "p4",
      });
      expect(hidden.exitCode === 4 && hidden.error?.code === "HIDDEN_TARGET" && runs === beforeRuns).toBe(true);
    }
  });

  test("[VSIG-017] CAS_CONFLICT divergence frame honors ViewSig window cut without leaking out-of-cut entities", async () => {
    const f = makeAcc();
    const prevEntities = [WIDGET_A, WIDGET_B];
    f.setFetch({
      entities: [
        { ...WIDGET_A, kind: "alpha-v2" },
        { ...WIDGET_B, kind: "beta-secret-v2" },
      ],
      cas: "v2",
    });
    const conflict = await checkVisibilityAndCas(
      makeCtx(),
      f.acc,
      widgetCodec,
      tokenFor(prevEntities, "v1", { fields: ["kind"], budget: 1 }),
      widgetScope,
      {},
      baselineFor(prevEntities, "v1"),
      "w-1",
      ["kind"],
      null,
      widgetInput(),
    );
    expect(conflict?.error?.code).toBe("CAS_CONFLICT");
    expect(conflict?.frame?.kind).toBe("delta");
    expect(conflict?.frame?.text).toContain("~ w-1 /kind:");
    expect(conflict?.frame?.text).not.toContain("w-2");
    expect(conflict?.frame?.text).not.toContain("+ w-1");
    expect(parseToken(conflict?.frame?.token ?? "").viewSig?.cutKey).toBe("w-1");

    const openPolicy = dyffr.bind("WidgetOpen", { key: "id", volatile: ["updatedAt"], secret: ["note"] });
    const openApp = dyffr
      .app({ name: "open-vsig", version: PROTOCOL_VERSION, store: createMemoryStore() })
      .authz(async () => TEST_IDENTITY)
      .entity(openPolicy)
      .query("widgets", { filters: EmptyFilterSchema, fetch: async () => ({ entities: [WIDGET_A, WIDGET_B], cas: "v1" }) })
      .mutate("putWidget", {
        args: IdArgsSchema,
        readScope: "widgets",
        writeScope: () => ({ kind: "omega" }),
        targetKey: (a: IdArgs) => a.id,
        run: async () => ({ kind: "committed", cas: "v2", entities: [WIDGET_A, WIDGET_B] }),
      });
    const qOpen = await openApp.invoke({ command: "widgets", args: {}, sync: { fields: ["kind"], budget: 1 }, traceId: "ov1" });
    const qFull = await openApp.invoke({ command: "widgets", args: {}, sync: { fields: ["kind", "note"] }, traceId: "ov2" });
    const openPrefix = (qOpen.frame?.token ?? "").split("~")[0] ?? "";
    const fullDigest = (qFull.frame?.token ?? "").split("~")[1]?.split(",")[0] ?? "";
    for (const [id, forged] of [
      ["w-2", `${(qOpen.frame?.token ?? "").split(",")[0]},cw-2`],
      ["w-1", `${openPrefix}~${fullDigest}`],
      ["w-2", openPrefix],
    ] as const) {
      const res = await openApp.invoke({
        command: "putWidget",
        args: { id },
        sync: { ifState: forged, opId: `op-ov-${forged}` },
        traceId: "ov3",
      });
      expect(res.exitCode).toBe(4);
    }
  });

  test("[SDK-005] plan mode emits intended transition lines without requiring an undocumented plan hook", async () => {
    const f = makeAcc();
    const tok = tokenFor([WIDGET_A], "v1");
    f.setFetch({ notModified: true });
    const planned = await runPlanMode(
      {
        args: IdArgsSchema,
        readScope: "wscope",
        writeScope: (a: EntityRecord) => ({ kind: a["kind"] }),
        targetKey: (a: EntityRecord) => String(a["id"]),
        run: commitEmpty,
      },
      { id: "w-1", kind: "omega" },
      f.acc,
      widgetCodec,
      tok,
      baselineFor([WIDGET_A], "v1"),
      {},
      "w-1",
      "compact",
    );
    expect(planned.outcome).toBe("OK");
    expect(planned.frame?.text ?? "").toContain("? plan precond=ok cas=v1");
    expect(
      (planned.frame?.text ?? "")
        .split("\n")
        .slice(1)
        .filter((l) => l.trim().length > 0).length,
    ).toBeGreaterThan(0);
    expect(planned.frame?.text).toContain('~ w-1 /kind: "alpha"→"omega"');

    let runs = 0;
    const store = createMemoryStore();
    const planApp = dyffr
      .app({ name: "plan-e2e", version: PROTOCOL_VERSION, store })
      .authz(async () => TEST_IDENTITY)
      .entity(WidgetPolicy)
      .query("widgets", { filters: EmptyFilterSchema, fetch: async () => ({ entities: [WIDGET_A], cas: "v1" }) })
      .mutate("putWidget", {
        args: IdArgsSchema,
        readScope: "widgets",
        writeScope: (a: EntityRecord) => ({ kind: a["kind"] }),
        targetKey: (a: EntityRecord) => String(a["id"]),
        requireOpId: true,
        run: async () => {
          runs += 1;
          return { kind: "committed", cas: "v2", entities: [WIDGET_A] };
        },
      });
    const base = await planApp.invoke({ command: "widgets", args: {}, sync: { fields: ["kind"], format: "compact" }, traceId: "pl-1" });
    const e2ePlan = await planApp.invoke({
      command: "putWidget",
      args: { id: "w-1", kind: "omega" },
      sync: { plan: true, ifState: base.frame?.token ?? "", format: "compact" },
      traceId: "pl-2",
    });
    expect(e2ePlan.outcome === "OK" && e2ePlan.exitCode === 0 && e2ePlan.frame?.token === null).toBe(true);
    expect(e2ePlan.frame?.text).toContain('~ w-1 /kind: "alpha"→"omega"');
    expect(runs).toBe(0);
    const planScope = (base.frame?.token ?? "").split("/")[0] ?? "";
    expect(
      await store.baselines.getBaseline(
        PROTOCOL_VERSION,
        planScope,
        widgetCodec.hashState(PROTOCOL_VERSION, [{ ...WIDGET_A, kind: "omega" }]),
      ),
    ).toBe(null);
  });
});
