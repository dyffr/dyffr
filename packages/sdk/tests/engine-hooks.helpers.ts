import { type CodecInstance, bindEntityPolicy, computeScope } from "@dyffr/codec";
import {
  type AxisFlags,
  type CompiledEntityPolicy,
  type EntityRecord,
  PROTOCOL_VERSION,
  type ProtocolVersion,
  type StoreBundle,
  type TransportApp,
  type TransportInvocationResult,
} from "@dyffr/contracts";
import { type DriverFetchResult, dyffr } from "../src/index";
import { EmptyFilterSchema, IdArgsSchema, TEST_IDENTITY, makeCodecHarness } from "./fixtures";

export const ItemPolicy: CompiledEntityPolicy<EntityRecord> = bindEntityPolicy<EntityRecord>("Item", { key: "id", volatile: ["rev"] }, [
  "id",
  "rev",
  "etaMin",
  "status",
]);

const harness = makeCodecHarness(ItemPolicy, "items");
export const itemCodec: CodecInstance<EntityRecord> = harness.codec;

export function itemScope(): string {
  return computeScope(PROTOCOL_VERSION, "items", {}, TEST_IDENTITY, itemCodec.schemaHash);
}

export const ITEMS: readonly EntityRecord[] = [
  { id: "i-1", rev: "r1", etaMin: 30, status: "open" },
  { id: "i-2", rev: "r1", etaMin: 45, status: "open" },
];

interface StoreReadSpy {
  readonly bundle: StoreBundle;
  baselineReads(): number;
  scopeMetaReads(): number;
}

export function spyStoreReads(store: StoreBundle): StoreReadSpy {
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

export function buildHookApp(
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

export async function queryItems(app: TransportApp, sync: AxisFlags, traceId: string): Promise<TransportInvocationResult> {
  return app.invoke({ command: "items", args: {}, sync, traceId });
}
