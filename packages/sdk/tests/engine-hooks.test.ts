import { describe, expect, test } from "bun:test";
import { bindEntityPolicy, computeScope } from "@dyffr/codec";
import {
  type EntityRecord,
  PROTOCOL_VERSION,
  type ProtocolVersion,
  type StoreBundle,
  type TransportApp,
  type TransportInvocationResult,
} from "@dyffr/contracts";
import { createMemoryStore } from "@dyffr/store";
import { parseToken } from "@dyffr/viewsig";
import { EmptyFilterSchema, IdArgsSchema, makeTaskRecord, makeThrowingStore } from "../../../scripts/test-helpers";
import { type DriverFetchResult, dyffr } from "../src/index";
import { TEST_IDENTITY, makeCodecHarness } from "./fixtures";

const ItemPolicy = bindEntityPolicy<EntityRecord>("Item", { key: "id", volatile: ["rev"] }, ["id", "rev", "etaMin", "status"]);
const { codec: itemCodec } = makeCodecHarness(ItemPolicy, "items");

const ITEMS: readonly EntityRecord[] = [
  { id: "i-1", rev: "r1", etaMin: 30, status: "open" },
  { id: "i-2", rev: "r1", etaMin: 45, status: "open" },
];

interface StoreReadSpy {
  readonly bundle: StoreBundle;
  baselineReads(): number;
  scopeMetaReads(): number;
}

function spyStoreReads(store: StoreBundle): StoreReadSpy {
  const inner = store.baselines;
  let baselineReads = 0;
  let scopeMetaReads = 0;
  const wrapped = {
    getBaseline: async (ver: ProtocolVersion, scope: string, state: string) => {
      baselineReads += 1;
      return inner.getBaseline(ver, scope, state);
    },
    putBaseline: (entry: Parameters<typeof inner.putBaseline>[0]) => inner.putBaseline(entry),
    getScopeMeta: async (ver: ProtocolVersion, scope: string) => {
      scopeMetaReads += 1;
      return inner.getScopeMeta(ver, scope);
    },
    putScopeMeta: (ver: ProtocolVersion, scope: string, meta: Parameters<typeof inner.putScopeMeta>[2]) =>
      inner.putScopeMeta(ver, scope, meta),
  };
  return {
    bundle: { baselines: wrapped, intents: store.intents, crypto: store.crypto },
    baselineReads: () => baselineReads,
    scopeMetaReads: () => scopeMetaReads,
  };
}

function buildHookApp(
  store: StoreBundle | undefined,
  hooks: { fetchBaseline?: () => Promise<readonly EntityRecord[] | null>; assertVisibility?: () => Promise<boolean> } = {},
): {
  readonly app: TransportApp;
  casArgs(): (string | undefined)[];
  setFetch(next: DriverFetchResult<EntityRecord>): void;
  runCount(): number;
} {
  let next: DriverFetchResult<EntityRecord> = { entities: ITEMS, cas: "v1" };
  const casSeen: (string | undefined)[] = [];
  let runs = 0;
  const app = dyffr
    .app({ name: "hook-app", version: PROTOCOL_VERSION, store })
    .authz(async () => TEST_IDENTITY)
    .entity(ItemPolicy)
    .query("items", {
      filters: EmptyFilterSchema,
      fetchBaseline: hooks.fetchBaseline,
      assertVisibility: hooks.assertVisibility,
      resolveScopeMeta: async () => null,
      fetch: async (params) => {
        casSeen.push(params.ifNoneMatchCas);
        return next;
      },
    })
    .mutate("patchItem", {
      args: IdArgsSchema,
      readScope: "items",
      writeScope: () => ({}),
      targetKey: (a: EntityRecord) => String(a["id"]),
      run: async () => {
        runs += 1;
        return { kind: "committed", cas: "v7", entities: [] };
      },
    });
  return {
    app,
    casArgs: () => casSeen,
    setFetch: (n) => {
      next = n;
    },
    runCount: () => runs,
  };
}

async function queryItems(
  app: TransportApp,
  sync: Record<string, unknown>,
  traceId: string,
): Promise<Awaited<ReturnType<TransportApp["invoke"]>>> {
  return app.invoke({ command: "items", args: {}, sync, traceId });
}

describe("sdk driver if-none-match cas", () => {
  test("[SDK-001] passes ifNoneMatchCas when tryFrameUnchanged is eligible and NotModified yields =", async () => {
    const { app, casArgs, setFetch } = buildHookApp(undefined);
    const base = await queryItems(app, { format: "compact" }, "sdk1-base");
    expect(base.exitCode).toBe(0);
    const tok = base.frame?.token ?? "";
    setFetch({ notModified: true });
    const sinceRes = await queryItems(app, { since: tok, format: "compact" }, "sdk1-since");
    expect(casArgs().at(-1)).toBe("v1");
    expect(sinceRes.exitCode).toBe(0);
    expect(sinceRes.frame?.text).toBe("=");
  });

  test("[SDK-001] omits ifNoneMatchCas for masked views on an empty cache so live entities arrive", async () => {
    const { app, casArgs, setFetch } = buildHookApp(undefined);
    const base = await queryItems(app, { format: "compact" }, "sdk2-base");
    const tok = base.frame?.token ?? "";
    expect(casArgs().at(-1)).toBe(undefined);
    const masked = await queryItems(app, { since: tok, fields: ["rev"], format: "compact" }, "sdk2-masked");
    expect(casArgs().at(-1)).toBe(undefined);
    expect(masked.exitCode).toBe(0);
    expect(masked.frame?.text).toContain("i-1");
    expect(masked.frame?.text).not.toBe("=");
    setFetch({ notModified: true });
  });

  test("[SDK-001] re-slices changed fields/budget from a warm cache without refetching", async () => {
    const store = createMemoryStore();
    const { app, casArgs, setFetch } = buildHookApp(store);
    const base = await queryItems(app, { format: "compact" }, "sdk3-base");
    expect(base.exitCode).toBe(0);
    const tok = base.frame?.token ?? "";
    setFetch({ notModified: true });
    const resliced = await queryItems(app, { since: tok, fields: ["rev"], budget: 1, format: "compact" }, "sdk3-reslice");
    expect(casArgs().at(-1)).toBe("v1");
    expect(resliced.exitCode).toBe(0);
    expect(resliced.frame === undefined).toBe(false);
    expect(casArgs().length).toBe(2);
    const coldTok = await queryItems(app, { since: tok, format: "compact" }, "sdk3-plain");
    expect(coldTok.frame?.text).toBe("=");
  });

  test("[MERKLE-004] mismatched --have never returns '=' via NotModified shortcut when CAS matches", async () => {
    const store = createMemoryStore();
    const app = dyffr
      .app({ name: "have-cas-app", version: PROTOCOL_VERSION, store })
      .authz(async () => TEST_IDENTITY)
      .entity(ItemPolicy)
      .query("items", {
        filters: EmptyFilterSchema,
        fetch: async (params) => (params.ifNoneMatchCas === "v1" ? { notModified: true } : { entities: ITEMS, cas: "v1" }),
      });
    const base = await queryItems(app, { format: "compact" }, "have-base");
    const tok = base.frame?.token ?? "";
    const healed = await queryItems(app, { since: tok, have: "dead0000:0", format: "compact" }, "have-mismatch");
    expect(healed.exitCode).toBe(0);
    expect(healed.frame?.kind).toBe("snapshot");
    expect(healed.frame?.text).not.toBe("=");
    expect(healed.frame?.text).toContain("i-1");
  });

  test("[CODEC-017] windowed --since delta rotates State on off-window upstream delete without spurious '< N'", async () => {
    const store = createMemoryStore();
    let live: DriverFetchResult<EntityRecord> = {
      entities: [
        { id: "i-1", rev: "r1", etaMin: 30, status: "open" },
        { id: "i-2", rev: "r1", etaMin: 45, status: "open" },
        { id: "i-3", rev: "r1", etaMin: 60, status: "open" },
      ],
      cas: "v1",
    };
    const app = dyffr
      .app({ name: "win-up-app", version: PROTOCOL_VERSION, store })
      .authz(async () => TEST_IDENTITY)
      .entity(ItemPolicy)
      .query("items", {
        filters: EmptyFilterSchema,
        fetch: async () => live,
      });
    const t0 = await queryItems(app, { fields: ["status"], budget: 1, format: "compact" }, "win-up-0");
    expect(t0.exitCode).toBe(0);
    const tok0 = t0.frame?.token ?? "";
    const prevState = parseToken(tok0).state;
    live = {
      entities: [
        { id: "i-1", rev: "r2", etaMin: 30, status: "open" },
        { id: "i-2", rev: "r2", etaMin: 45, status: "open" },
      ],
      cas: "v2",
    };
    const d1 = await queryItems(app, { since: tok0, fields: ["status"], budget: 1, format: "compact" }, "win-up-1");
    expect(d1.exitCode).toBe(0);
    expect(d1.frame?.kind).toBe("delta");
    expect(parseToken(d1.frame?.token ?? "").state).not.toBe(prevState);
    expect(d1.frame?.text).not.toMatch(/^< /m);
    expect(d1.frame?.text).toContain("1/2");
    live = {
      entities: [
        { id: "i-1", rev: "r3", etaMin: 30, status: "packed" },
        { id: "i-2", rev: "r3", etaMin: 45, status: "open" },
      ],
      cas: "v3",
    };
    const d2 = await queryItems(app, { since: d1.frame?.token ?? "", fields: ["status"], budget: 1, format: "compact" }, "win-up-2");
    expect(d2.exitCode).toBe(0);
    expect(d2.frame?.text).toContain("i-1");
    expect(d2.frame?.text).toContain('status="packed"');
    expect(d2.frame?.text).not.toMatch(/^< /m);
  });

  test("[MCP-005] uncaught driver fetch/run and store adapter exceptions return ERROR outcome", async () => {
    const badStore = makeThrowingStore();
    const caught = async (
      run: () => Promise<TransportInvocationResult>,
    ): Promise<{ threw: unknown; result: TransportInvocationResult | null }> => {
      try {
        return { threw: null, result: await run() };
      } catch (err) {
        return { threw: err, result: null };
      }
    };

    const storeThrowApp = dyffr
      .app({ name: "err-store-app", version: PROTOCOL_VERSION, store: badStore })
      .authz(async () => TEST_IDENTITY)
      .entity(ItemPolicy)
      .query("items", {
        filters: EmptyFilterSchema,
        fetch: async () => ({ entities: ITEMS, cas: "v1" }),
      });
    const qStore = await caught(() => queryItems(storeThrowApp, {}, "err-store"));
    expect(qStore.threw).toBeNull();
    expect(qStore.result?.outcome).toBe("ERROR");
    expect(qStore.result?.exitCode).toBe(1);

    const fetchThrowApp = dyffr
      .app({ name: "err-fetch-app", version: PROTOCOL_VERSION, store: badStore })
      .authz(async () => TEST_IDENTITY)
      .entity(ItemPolicy)
      .query("items", {
        filters: EmptyFilterSchema,
        resolveScopeMeta: async () => null,
        fetch: async () => {
          throw new Error("backend 503");
        },
      })
      .mutate("patchItem", {
        args: IdArgsSchema,
        readScope: "items",
        writeScope: () => ({}),
        targetKey: (a: EntityRecord) => String(a["id"]),
        run: async () => {
          throw new Error("run 503");
        },
      });
    const qFetch = await caught(() => queryItems(fetchThrowApp, {}, "err-fetch"));
    expect(qFetch.threw).toBeNull();
    expect(qFetch.result?.outcome).toBe("ERROR");
    expect(qFetch.result?.exitCode).toBe(1);

    const m = await caught(() =>
      fetchThrowApp.invoke({ command: "patchItem", args: { id: "i-1" }, sync: { opId: "op-err-1" }, traceId: "err-m" }),
    );
    expect(m.threw).toBeNull();
    expect(m.result?.outcome).toBe("AMBIGUOUS_COMMIT");
    expect(m.result?.exitCode).toBe(6);
  });
});

describe("sdk engine override hooks", () => {
  test("[SDK-002] fetchBaseline/assertVisibility/resolveScopeMeta hooks serve reads and writes with zero store reads", async () => {
    const spy = spyStoreReads(createMemoryStore());
    const hookItems: readonly EntityRecord[] = [
      { id: "i-1", rev: "r9", etaMin: 5, status: "open" },
      { id: "i-2", rev: "r9", etaMin: 6, status: "open" },
    ];
    const { app, runCount } = buildHookApp(spy.bundle, {
      fetchBaseline: async () => hookItems,
      assertVisibility: async () => true,
    });
    const base = await queryItems(app, { format: "compact" }, "sdk4-base");
    expect(base.exitCode).toBe(0);
    const sinceRes = await queryItems(app, { since: base.frame?.token ?? "", fields: ["etaMin"], format: "compact" }, "sdk4-since");
    expect(sinceRes.exitCode).toBe(0);
    expect(sinceRes.frame?.kind).toBe("delta");
    const scope = computeScope(PROTOCOL_VERSION, "items", {}, TEST_IDENTITY, itemCodec.schemaHash);
    const windowed = itemCodec.frame({
      scope,
      prev: null,
      curr: { state: itemCodec.hashState(PROTOCOL_VERSION, ITEMS), cas: "v1", entities: ITEMS },
      view: { after: "i-1" },
    });
    const mut = await app.invoke({
      command: "patchItem",
      args: { id: "i-2" },
      sync: { ifState: windowed.token ?? "", opId: "op-hook-1" },
      traceId: "sdk4-mut",
    });
    expect(mut.exitCode).toBe(0);
    expect(runCount()).toBe(1);
    expect(spy.baselineReads()).toBe(0);
    expect(spy.scopeMetaReads()).toBe(0);
  });

  test("[SDK-008] volatile field in sync.fields bypasses unchanged shortcut and emits live values on CAS-unchanged widening", async () => {
    const VolPolicy = bindEntityPolicy<EntityRecord>("Vol", { key: "id", volatile: ["etaMin"] }, ["id", "status", "etaMin"]);
    let liveEta = 111;
    const app = dyffr
      .app({ name: "vol-cas-unchanged", version: PROTOCOL_VERSION, store: createMemoryStore() })
      .authz(async () => TEST_IDENTITY)
      .entity(VolPolicy)
      .query("items", {
        filters: EmptyFilterSchema,
        fetch: async () => ({
          entities: [
            { id: "i-1", status: "open", etaMin: liveEta },
            { id: "i-2", status: "open", etaMin: 999 },
          ],
          cas: "v1",
        }),
      });
    const base = await queryItems(app, { fields: ["status", "etaMin"], format: "compact" }, "v-a0");
    liveEta = 222;
    const poll = await queryItems(app, { since: base.frame?.token ?? "", fields: ["status", "etaMin"], format: "compact" }, "v-a1");
    expect(poll.frame?.text !== "=" && (poll.frame?.text ?? "").includes("222")).toBe(true);
    liveEta = 111;
    const narrow = await queryItems(app, { fields: ["status"], format: "compact" }, "v-b0");
    liveEta = 444;
    const widened = await queryItems(app, { since: narrow.frame?.token ?? "", fields: ["status", "etaMin"], format: "compact" }, "v-b1");
    expect((widened.frame?.text ?? "").includes("444") && !(widened.frame?.text ?? "").includes("111")).toBe(true);

    liveEta = 555;
    const wBase = await queryItems(app, { fields: ["status", "etaMin"], budget: 1, format: "compact" }, "v-w0");
    liveEta = 666;
    const wPoll = await queryItems(
      app,
      { since: wBase.frame?.token ?? "", fields: ["status", "etaMin"], budget: 1, format: "compact" },
      "v-w1",
    );
    expect(wPoll.frame?.kind === "delta" && (wPoll.frame?.text ?? "").includes("666")).toBe(true);
    liveEta = 111;
    const wNarrow = await queryItems(app, { fields: ["status"], budget: 1, format: "compact" }, "v-wn");
    liveEta = 777;
    const wWiden = await queryItems(
      app,
      { since: wNarrow.frame?.token ?? "", fields: ["status", "etaMin"], budget: 1, format: "compact" },
      "v-ww",
    );
    expect((wWiden.frame?.text ?? "").includes("777") && !(wWiden.frame?.text ?? "").includes("111")).toBe(true);
  });

  test("[SDK-009] windowed --since omits ifNoneMatchCas and detects upstream state change even when CAS matches", async () => {
    let liveStatus = "pending";
    const seen: (string | undefined)[] = [];
    const app = dyffr
      .app({ name: "win-stale-up", version: PROTOCOL_VERSION, store: createMemoryStore() })
      .authz(async () => TEST_IDENTITY)
      .entity(ItemPolicy)
      .query("items", {
        filters: EmptyFilterSchema,
        fetch: async (params) => {
          seen.push(params.ifNoneMatchCas);
          return {
            entities: [
              { id: "i-1", rev: "r1", etaMin: 30, status: liveStatus },
              { id: "i-2", rev: "r1", etaMin: 45, status: "pending" },
            ],
            cas: "v1",
          };
        },
      });
    const win = await queryItems(app, { fields: ["status"], budget: 1, format: "compact" }, "wu-0");
    liveStatus = "packed";
    const poll = await queryItems(app, { since: win.frame?.token ?? "", fields: ["status"], budget: 1, format: "compact" }, "wu-1");
    expect(seen.at(-1)).toBe(undefined);
    expect(poll.frame?.kind).toBe("delta");
    expect(poll.frame?.text ?? "").toContain('~ i-1 /status: "pending"→"packed"');
  });

  test("[SDK-010] open-schema d<Fields4> windowed slice emits =:<NewCAS> without false displacement after priority shift", async () => {
    const TaskOpen = dyffr.bind("Task", {
      key: "id",
      identity: ["worker", "shift"],
      volatile: ["etaMin", "updatedAt"],
      secret: ["pin"],
      noise: ["reqId"],
      keyedMaps: { loads: "pallet" },
    });
    let cas = "v1";
    let rows: EntityRecord[] = [
      makeTaskRecord("tsk-001", "night", "t1"),
      makeTaskRecord("tsk-002", "day", "t1"),
      makeTaskRecord("tsk-003", "day", "t1"),
      makeTaskRecord("tsk-004", "day", "t1"),
      ...Array.from({ length: 16 }, (_, i) => makeTaskRecord(`bulk-${String(i + 1).padStart(2, "0")}`, "day", "t1")),
    ];
    const app = dyffr
      .app({ name: "open-vol", version: PROTOCOL_VERSION, store: createMemoryStore() })
      .authz(async () => TEST_IDENTITY)
      .entity(TaskOpen)
      .query("tasks", {
        filters: EmptyFilterSchema,
        priority: (t) => (t["shift"] === "night" ? 0 : 1),
        fetch: async () => ({ entities: rows, cas }),
      });
    const view = { fields: ["status", "site", "loads", "etaMin"], budget: 75, format: "compact" as const };
    const q1 = await app.invoke({ command: "tasks", args: {}, sync: view, traceId: "ov-1" });
    rows = [
      makeTaskRecord("tsk-001", "night", "t1"),
      makeTaskRecord("tsk-002", "day", "t1"),
      makeTaskRecord("tsk-003", "day", "t1"),
      makeTaskRecord("tsk-004", "night", "t1"),
    ];
    cas = "v2";
    const q2 = await app.invoke({ command: "tasks", args: {}, sync: { ...view, since: q1.frame?.token ?? "" }, traceId: "ov-2" });
    expect(q2.frame?.token ?? "").toContain("~d");
    expect(parseToken(q2.frame?.token ?? "").viewSig?.cutKey).toBe("tsk-004");
    rows = rows.map((r) => (r["id"] === "tsk-001" ? { ...r, updatedAt: "t2" } : r));
    cas = "v3";
    const q3 = await app.invoke({ command: "tasks", args: {}, sync: { ...view, since: q2.frame?.token ?? "" }, traceId: "ov-3" });
    expect(q3.frame?.text).toBe("=:v3");
    expect(q3.frame?.text ?? "").not.toMatch(/^< /m);
    expect(parseToken(q3.frame?.token ?? "").viewSig?.hop ?? 0).toBe(parseToken(q2.frame?.token ?? "").viewSig?.hop ?? 0);
  });
});
