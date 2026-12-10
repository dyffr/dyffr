import { describe, expect, test } from "bun:test";
import { type CodecInstance, bindEntityPolicy, computeScope, createCodec } from "@dyffr/codec";
import {
  type AuthzIdentity,
  type DriverFetchResult,
  type EntityRecord,
  type JsonObject,
  type JsonSchemaSpec,
  PROTOCOL_VERSION,
  type ProtocolVersion,
  type StandardSchemaResult,
  type StoreBundle,
  type TransportApp,
  encodeBase64Url,
  encodeUtf8,
} from "@dyffr/contracts";
import { createMemoryStore } from "@dyffr/store";
import { dyffr } from "../src/index";

const ItemPolicy = bindEntityPolicy<EntityRecord>("Item", { key: "id", volatile: ["rev"] }, ["id", "rev", "etaMin", "status"]);

const itemCrypto = {
  hmac: (value: string, fieldPath?: string): string => `hmac:${encodeBase64Url(encodeUtf8(`eh|${fieldPath ?? ""}|${value}`))}`,
  versionId: (value: string): string => `ever:${encodeBase64Url(encodeUtf8(value))}`,
};

const itemCodec: CodecInstance<EntityRecord> = createCodec<EntityRecord>(ItemPolicy, {
  crypto: itemCrypto,
  protocolVer: PROTOCOL_VERSION,
});

const ITEMS: readonly EntityRecord[] = [
  { id: "i-1", rev: "r1", etaMin: 30, status: "open" },
  { id: "i-2", rev: "r1", etaMin: 45, status: "open" },
];

const IDENTITY: AuthzIdentity = { principal: "p-eh", scope: "eh-scope" };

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
    .authz(async () => IDENTITY)
    .entity(ItemPolicy)
    .query("items", {
      filters: ItemsFilterSchema,
      fetchBaseline: hooks.fetchBaseline,
      assertVisibility: hooks.assertVisibility,
      resolveScopeMeta: async () => null,
      fetch: async (params) => {
        casSeen.push(params.ifNoneMatchCas);
        return next;
      },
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
    const scope = computeScope(PROTOCOL_VERSION, "items", {}, IDENTITY, itemCodec.schemaHash);
    const windowed = itemCodec.frame({
      scope,
      prev: null,
      curr: { state: itemCodec.hashState(PROTOCOL_VERSION, ITEMS), cas: "v1", entities: ITEMS },
      view: { after: "i-1" },
    });
    expect(spy.baselineReads()).toBe(0);
    expect(spy.scopeMetaReads()).toBe(0);
    const mut = await app.invoke({
      command: "patchItem",
      args: { id: "i-2" },
      sync: { ifState: windowed.token ?? "", opId: "op-hook-1" },
      traceId: "sdk4-mut",
    });
    expect(mut.exitCode).toBe(0);
    expect(runCount()).toBe(1);
    expect(spy.scopeMetaReads()).toBe(0);
  });
});
