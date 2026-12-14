import { describe, expect, test } from "bun:test";
import { type CodecInstance, bindEntityPolicy, computeScope, createCodec } from "@dyffr/codec";
import {
  type AuthzIdentity,
  type EntityRecord,
  type JsonObject,
  type JsonSchemaSpec,
  PROTOCOL_VERSION,
  type ProtocolVersion,
  type StandardSchemaResult,
  type StoreBundle,
  type TransportApp,
  type TransportInvocationResult,
  encodeBase64Url,
  encodeUtf8,
} from "@dyffr/contracts";
import { createMemoryStore } from "@dyffr/store";
import { type DriverFetchParams, type DriverFetchResult, dyffr } from "../src/index";

const ItemPolicy = bindEntityPolicy<EntityRecord>("Item", { key: "id", volatile: ["rev"] }, ["id", "rev", "etaMin", "status"]);

const itemCrypto = {
  hmac: (value: string, fieldPath?: string): string => `hmac:${encodeBase64Url(encodeUtf8(`ax|${fieldPath ?? ""}|${value}`))}`,
  versionId: (value: string): string => `aver:${encodeBase64Url(encodeUtf8(value))}`,
};

const itemCodec: CodecInstance<EntityRecord> = createCodec<EntityRecord>(ItemPolicy, {
  crypto: itemCrypto,
  protocolVer: PROTOCOL_VERSION,
});

const ITEMS: readonly EntityRecord[] = [
  { id: "i-1", rev: "r1", etaMin: 30, status: "open" },
  { id: "i-2", rev: "r1", etaMin: 45, status: "open" },
];

const IDENTITY: AuthzIdentity = { principal: "p-ax", scope: "ax-scope" };

const ItemsFilterSchema: JsonSchemaSpec<EntityRecord> = {
  type: "object",
  properties: {},
  decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
};

const ItemArgsSchema: JsonSchemaSpec<EntityRecord> = {
  type: "object",
  properties: { id: { type: "string" } },
  required: ["id"],
  decode: (v: JsonObject): StandardSchemaResult<EntityRecord> =>
    typeof v["id"] === "string" ? { value: { id: v["id"] } } : { issues: [{ message: "id required", path: ["id"] }] },
};

interface IntentCounter {
  readonly bundle: StoreBundle;
  writes(): number;
}

function countIntentWrites(store: StoreBundle): IntentCounter {
  const inner = store.intents;
  if (inner === null) throw new TypeError("intents required");
  let writes = 0;
  const wrapped = {
    getIntent: (ver: ProtocolVersion, scope: string, opId: string) => inner.getIntent(ver, scope, opId),
    putIntentPending: async (record: Parameters<typeof inner.putIntentPending>[0]) => {
      writes += 1;
      return inner.putIntentPending(record);
    },
    finalizeIntent: async (ver: ProtocolVersion, scope: string, opId: string, update: Parameters<typeof inner.finalizeIntent>[3]) => {
      writes += 1;
      await inner.finalizeIntent(ver, scope, opId, update);
    },
  };
  return { bundle: { baselines: store.baselines, intents: wrapped, crypto: store.crypto }, writes: () => writes };
}

interface VersionReadSpy {
  readonly bundle: StoreBundle;
  readsAt(ver: number): number;
}

function spyBaselineReads(store: StoreBundle): VersionReadSpy {
  const inner = store.baselines;
  const counts = new Map<number, number>();
  const wrapped = {
    getBaseline: async (ver: ProtocolVersion, scope: string, state: string) => {
      counts.set(ver, (counts.get(ver) ?? 0) + 1);
      return inner.getBaseline(ver, scope, state);
    },
    putBaseline: (entry: Parameters<typeof inner.putBaseline>[0]) => inner.putBaseline(entry),
    getScopeMeta: (ver: ProtocolVersion, scope: string) => inner.getScopeMeta(ver, scope),
    putScopeMeta: (ver: ProtocolVersion, scope: string, meta: Parameters<typeof inner.putScopeMeta>[2]) =>
      inner.putScopeMeta(ver, scope, meta),
  };
  return { bundle: { baselines: wrapped, intents: store.intents, crypto: store.crypto }, readsAt: (ver) => counts.get(ver) ?? 0 };
}

function buildAxApp(store?: StoreBundle): {
  readonly app: TransportApp;
  setFetch(next: DriverFetchResult<EntityRecord>): void;
  runCount(): number;
} {
  let next: DriverFetchResult<EntityRecord> = { entities: ITEMS, cas: "v1" };
  let runs = 0;
  const app = dyffr
    .app({ name: "ax-app", version: PROTOCOL_VERSION, store })
    .authz(async () => IDENTITY)
    .entity(ItemPolicy)
    .query("items", {
      filters: ItemsFilterSchema,
      fetch: async (_params: DriverFetchParams<EntityRecord>) => next,
    })
    .mutate("patchItem", {
      args: ItemArgsSchema,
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
    setFetch: (n) => {
      next = n;
    },
    runCount: () => runs,
  };
}

async function invokeQuery(app: TransportApp, sync: Record<string, unknown>, traceId: string): Promise<TransportInvocationResult> {
  return app.invoke({ command: "items", args: {}, sync, traceId });
}

describe("sdk axioms", () => {
  test("[AXIOM-005] v1 isolates writes under states/1 and degrades foreign-version --since to snapshot", async () => {
    const store = createMemoryStore();
    const spy = spyBaselineReads(store);
    const foreignVer = 2 as ProtocolVersion;
    const v2Codec = createCodec<EntityRecord>(ItemPolicy, { crypto: itemCrypto, protocolVer: foreignVer });
    const v1Scope = computeScope(PROTOCOL_VERSION, "items", {}, IDENTITY, itemCodec.schemaHash);
    const v2Scope = computeScope(foreignVer, "items", {}, IDENTITY, v2Codec.schemaHash);
    expect(v1Scope).not.toBe(v2Scope);
    const foreign = v2Codec.frame({
      scope: v2Scope,
      prev: null,
      curr: { state: v2Codec.hashState(foreignVer, ITEMS), cas: "v2", entities: ITEMS },
      view: {},
    });
    const { app } = buildAxApp(spy.bundle);
    const cold = await invokeQuery(app, {}, "ax5-cold");
    expect(cold.exitCode).toBe(0);
    const fullForeign = foreign.token ?? "";
    const bareForeign = fullForeign.slice(fullForeign.indexOf("/") + 1);
    for (const [traceId, tok] of [
      ["ax5-cross-full", fullForeign],
      ["ax5-cross-bare", bareForeign],
    ] as const) {
      const cross = await invokeQuery(app, { since: tok }, traceId);
      expect(cross.exitCode).toBe(0);
      expect(cross.frame?.kind).toBe("snapshot");
      expect(cross.frame?.text.startsWith("@")).toBe(true);
    }
    expect(spy.readsAt(2)).toBe(0);
    const v1Entry = await store.baselines.getBaseline(PROTOCOL_VERSION, v1Scope, itemCodec.hashState(PROTOCOL_VERSION, ITEMS));
    expect(v1Entry?.cas).toBe("v1");
  });

  test("[AXIOM-006] cold read emits full snapshot and wiped --have triggers snapshot self-heal", async () => {
    const store = createMemoryStore();
    const { app } = buildAxApp(store);
    const cold = await invokeQuery(app, { format: "compact" }, "ax6-cold");
    expect(cold.exitCode).toBe(0);
    expect(cold.frame?.kind).toBe("snapshot");
    expect(cold.frame?.text.startsWith("@")).toBe(true);
    const tok = cold.frame?.token ?? "";
    const healed = await invokeQuery(app, { since: tok, have: "0000dead:0", format: "compact" }, "ax6-heal");
    expect(healed.exitCode).toBe(0);
    expect(healed.frame?.kind).toBe("snapshot");
    expect(healed.frame?.text.startsWith("@")).toBe(true);
    expect(healed.frame?.text).not.toBe("=");
  });

  test("[AXIOM-003] --since/--have/--repair reads never invoke mutation run nor write intent WAL", async () => {
    const counter = countIntentWrites(createMemoryStore());
    const { app, runCount } = buildAxApp(counter.bundle);
    const base = await invokeQuery(app, { format: "compact" }, "ax3-base");
    expect(base.exitCode).toBe(0);
    const tok = base.frame?.token ?? "";
    const unchanged = await invokeQuery(app, { since: tok, format: "compact" }, "ax3-since");
    expect(unchanged.exitCode).toBe(0);
    const healed = await invokeQuery(app, { since: tok, have: "zzzzzzzz:1", format: "compact" }, "ax3-have");
    expect(healed.exitCode).toBe(0);
    const repaired = await invokeQuery(app, { since: tok, repair: "i-1", format: "compact" }, "ax3-repair");
    expect(repaired.exitCode).toBe(0);
    expect(runCount()).toBe(0);
    expect(counter.writes()).toBe(0);
  });

  test("[AXIOM-004] intent flags on a pure read reject per axis schema without touching mutation paths", async () => {
    const counter = countIntentWrites(createMemoryStore());
    const { app, runCount } = buildAxApp(counter.bundle);
    const plain = await invokeQuery(app, { format: "compact" }, "ax4-plain");
    expect(plain.exitCode).toBe(0);
    const tok = plain.frame?.token ?? "";
    const withIntents = await invokeQuery(
      app,
      { ifState: tok, opId: "op-read-1", plan: true, allowRacyCas: true, format: "compact" },
      "ax4-intent",
    );
    expect(withIntents.outcome).toBe("ERROR");
    expect(withIntents.exitCode).toBe(1);
    expect(withIntents.error?.code).toBe("AXIS_VIOLATION");
    expect(withIntents.frame).toBe(undefined);
    const after = await invokeQuery(app, { since: tok, format: "compact" }, "ax4-after");
    expect(after.exitCode).toBe(0);
    expect(runCount()).toBe(0);
    expect(counter.writes()).toBe(0);
  });
});
