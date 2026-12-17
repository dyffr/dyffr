import { describe, expect, test } from "bun:test";
import { bindEntityPolicy } from "@dyffr/codec";
import { type EntityRecord, PROTOCOL_VERSION } from "@dyffr/contracts";
import { createMemoryStore } from "@dyffr/store";
import { parseToken } from "@dyffr/viewsig";
import { EmptyFilterSchema, makeTaskRecord } from "../../../scripts/test-helpers";
import { dyffr } from "../src/index";
import { ITEMS, ItemPolicy, buildHookApp, itemCodec, itemScope, queryItems, spyStoreReads } from "./engine-hooks.helpers";
import { TEST_IDENTITY } from "./fixtures";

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
    const scope = itemScope();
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
