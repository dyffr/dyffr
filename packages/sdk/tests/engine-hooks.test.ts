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
import { parseToken } from "@dyffr/viewsig";
import { type DriverFetchResult, dyffr } from "../src/index";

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

  test("[MERKLE-004] mismatched --have never returns '=' via NotModified shortcut when CAS matches", async () => {
    const store = createMemoryStore();
    const app = dyffr
      .app({ name: "have-cas-app", version: PROTOCOL_VERSION, store })
      .authz(async () => IDENTITY)
      .entity(ItemPolicy)
      .query("items", {
        filters: ItemsFilterSchema,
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
      .authz(async () => IDENTITY)
      .entity(ItemPolicy)
      .query("items", {
        filters: ItemsFilterSchema,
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
    const badStore: StoreBundle = {
      ...createMemoryStore(),
      baselines: {
        getBaseline: async () => {
          throw new Error("redis down");
        },
        putBaseline: async () => {
          throw new Error("s3 down");
        },
        getScopeMeta: async () => {
          throw new Error("redis down");
        },
        putScopeMeta: async () => {
          throw new Error("s3 down");
        },
      },
    };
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
      .authz(async () => IDENTITY)
      .entity(ItemPolicy)
      .query("items", {
        filters: ItemsFilterSchema,
        fetch: async () => ({ entities: ITEMS, cas: "v1" }),
      });
    const qStore = await caught(() => queryItems(storeThrowApp, {}, "err-store"));
    expect(qStore.threw).toBeNull();
    expect(qStore.result?.outcome).toBe("ERROR");
    expect(qStore.result?.exitCode).toBe(1);

    const fetchThrowApp = dyffr
      .app({ name: "err-fetch-app", version: PROTOCOL_VERSION, store: badStore })
      .authz(async () => IDENTITY)
      .entity(ItemPolicy)
      .query("items", {
        filters: ItemsFilterSchema,
        resolveScopeMeta: async () => null,
        fetch: async () => {
          throw new Error("backend 503");
        },
      })
      .mutate("patchItem", {
        args: ItemArgsSchema,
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
    const scope = computeScope(PROTOCOL_VERSION, "items", {}, IDENTITY, itemCodec.schemaHash);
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
});
