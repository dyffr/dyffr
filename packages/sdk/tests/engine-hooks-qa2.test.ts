import { describe, expect, test } from "bun:test";
import { bindEntityPolicy } from "@dyffr/codec";
import {
  type AuthzIdentity,
  type EntityRecord,
  type JsonObject,
  type JsonSchemaSpec,
  PROTOCOL_VERSION,
  type StandardSchemaResult,
} from "@dyffr/contracts";
import { createMemoryStore } from "@dyffr/store";
import { dyffr } from "../src/index";

const ItemPolicy = bindEntityPolicy<EntityRecord>("Item", { key: "id", volatile: ["rev"] }, ["id", "rev", "etaMin", "status"]);

const IDENTITY: AuthzIdentity = { principal: "p-eh", scope: "eh-scope" };

const ItemsFilterSchema: JsonSchemaSpec<EntityRecord> = {
  type: "object",
  properties: {},
  decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
};

describe("sdk engine override hooks (companion)", () => {
  test("[SDK-008] volatile field in sync.fields bypasses unchanged shortcut and emits live values on CAS-unchanged widening", async () => {
    const store = createMemoryStore();
    const VolPolicy = bindEntityPolicy<EntityRecord>("Vol", { key: "id", volatile: ["etaMin"] }, ["id", "status", "etaMin"]);
    let liveEta = 111;
    const app = dyffr
      .app({ name: "vol-cas-unchanged", version: PROTOCOL_VERSION, store })
      .authz(async () => IDENTITY)
      .entity(VolPolicy)
      .query("items", {
        filters: ItemsFilterSchema,
        fetch: async () => ({ entities: [{ id: "i-1", status: "open", etaMin: liveEta }], cas: "v1" }),
      });

    const base = await app.invoke({
      command: "items",
      args: {},
      sync: { fields: ["status", "etaMin"], format: "compact" },
      traceId: "v-a0",
    });
    liveEta = 222;
    const sameFieldsPoll = await app.invoke({
      command: "items",
      args: {},
      sync: { since: base.frame?.token ?? "", fields: ["status", "etaMin"], format: "compact" },
      traceId: "v-a1",
    });
    expect(sameFieldsPoll.frame?.text).not.toBe("=");
    expect(sameFieldsPoll.frame?.text ?? "").toContain("222");

    liveEta = 111;
    const narrow = await app.invoke({ command: "items", args: {}, sync: { fields: ["status"], format: "compact" }, traceId: "v-b0" });
    liveEta = 444;
    const widened = await app.invoke({
      command: "items",
      args: {},
      sync: { since: narrow.frame?.token ?? "", fields: ["status", "etaMin"], format: "compact" },
      traceId: "v-b1",
    });
    expect(widened.frame?.text ?? "").toContain("444");
    expect(widened.frame?.text ?? "").not.toContain("111");
  });

  test("[SDK-009] windowed --since omits ifNoneMatchCas and detects upstream state change even when CAS matches", async () => {
    const store = createMemoryStore();
    let liveStatus = "pending";
    const seenIfNoneMatch: (string | undefined)[] = [];
    const app = dyffr
      .app({ name: "win-stale-up", version: PROTOCOL_VERSION, store })
      .authz(async () => IDENTITY)
      .entity(ItemPolicy)
      .query("items", {
        filters: ItemsFilterSchema,
        fetch: async (params) => {
          seenIfNoneMatch.push(params.ifNoneMatchCas);
          return {
            entities: [
              { id: "i-1", rev: "r1", etaMin: 30, status: liveStatus },
              { id: "i-2", rev: "r1", etaMin: 45, status: "pending" },
            ],
            cas: "v1",
          };
        },
      });
    const win = await app.invoke({
      command: "items",
      args: {},
      sync: { fields: ["status"], budget: 1, format: "compact" },
      traceId: "wu-0",
    });
    liveStatus = "packed";
    const poll = await app.invoke({
      command: "items",
      args: {},
      sync: { since: win.frame?.token ?? "", fields: ["status"], budget: 1, format: "compact" },
      traceId: "wu-1",
    });
    expect(seenIfNoneMatch.at(-1)).toBe(undefined);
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
    const mk = (id: string, shift: "night" | "day", updatedAt: string): EntityRecord => ({
      id,
      worker: `w-${id}`,
      shift,
      status: "pending",
      site: { bay: `bay-padding-${id}-0001`, note: "" },
      loads: { [`plt-${id}`]: { qty: 1, weight: 50 } },
      etaMin: 25,
      updatedAt,
      pin: `pin-${id}`,
      reqId: `req-${id}`,
    });
    let cas = "v1";
    let rows: EntityRecord[] = [
      mk("tsk-001", "night", "t1"),
      mk("tsk-002", "day", "t1"),
      mk("tsk-003", "day", "t1"),
      mk("tsk-004", "day", "t1"),
      ...Array.from({ length: 16 }, (_, i) => mk(`bulk-${String(i + 1).padStart(2, "0")}`, "day", "t1")),
    ];
    const app = dyffr
      .app({ name: "open-vol", version: PROTOCOL_VERSION, store: createMemoryStore() })
      .authz(async () => IDENTITY)
      .entity(TaskOpen)
      .query("tasks", {
        filters: ItemsFilterSchema,
        priority: (t) => (t["shift"] === "night" ? 0 : 1),
        fetch: async () => ({ entities: rows, cas }),
      });
    const view = { fields: ["status", "site", "loads", "etaMin"], budget: 75, format: "compact" as const };
    const q1 = await app.invoke({ command: "tasks", args: {}, sync: view, traceId: "ov-1" });
    rows = [mk("tsk-001", "night", "t1"), mk("tsk-002", "day", "t1"), mk("tsk-003", "day", "t1"), mk("tsk-004", "night", "t1")];
    cas = "v2";
    const q2 = await app.invoke({ command: "tasks", args: {}, sync: { ...view, since: q1.frame?.token ?? "" }, traceId: "ov-2" });
    expect(q2.frame?.token ?? "").toContain("~d");
    rows = rows.map((r) => (r["id"] === "tsk-001" ? { ...r, updatedAt: "t2" } : r));
    cas = "v3";
    const q3 = await app.invoke({ command: "tasks", args: {}, sync: { ...view, since: q2.frame?.token ?? "" }, traceId: "ov-3" });
    expect(q3.frame?.text).toBe("=:v3");
    expect(q3.frame?.text ?? "").not.toMatch(/^< /m);
  });
});
