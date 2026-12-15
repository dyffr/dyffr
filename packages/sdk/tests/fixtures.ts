import { type CodecInstance, type ViewOptions, computeScope, createCodec } from "@dyffr/codec";
import {
  type AuthzIdentity,
  type BaselineEntry,
  type CompiledEntityPolicy,
  type EntityRecord,
  type JsonObject,
  PROTOCOL_VERSION,
  type ParsedToken,
  type StoreBundle,
  type TransportInvocationResult,
} from "@dyffr/contracts";
import type { CryptoProvider } from "@dyffr/contracts";
import { parseToken } from "@dyffr/viewsig";
import type { createShopApp } from "../../../examples/shop/src/shop.wire";
import { makeMockCrypto } from "../../../scripts/test-helpers";
import type { DriverFetchResult, PipelineContext, RegisteredQueryAccessor } from "../src/sdk.types";

export const TEST_IDENTITY: AuthzIdentity = { principal: "p-test", scope: "test-scope" };
export const TEST_CRYPTO: CryptoProvider = makeMockCrypto("sdk-test");

export interface QueryAccessorStub {
  readonly acc: RegisteredQueryAccessor;
  setFetch(next: DriverFetchResult<EntityRecord> | Error): void;
}

export function makeAccessorStub(
  policy: CompiledEntityPolicy<EntityRecord>,
  initial: DriverFetchResult<EntityRecord>,
  priority?: (entity: EntityRecord) => number,
): QueryAccessorStub {
  let result: DriverFetchResult<EntityRecord> | Error = initial;
  const acc: RegisteredQueryAccessor = {
    policy,
    fetch: async () => {
      if (result instanceof Error) throw result;
      return result;
    },
    parseFilters: async (raw) => raw,
    hooks: {},
    priority,
  };
  return {
    acc,
    setFetch: (next) => {
      result = next;
    },
  };
}

export function makePipelineCtx(
  policy: CompiledEntityPolicy<EntityRecord>,
  name: string,
  opts: { readonly store?: StoreBundle; readonly gateDir?: string; readonly identity?: AuthzIdentity } = {},
): PipelineContext<EntityRecord> {
  return {
    config: {
      name,
      version: PROTOCOL_VERSION,
      store: opts.store,
      gate: opts.gateDir === undefined ? undefined : { lockDir: opts.gateDir, minBackoffMs: 1, maxBackoffMs: 2 },
    },
    policy,
    authz: async () => opts.identity ?? TEST_IDENTITY,
  };
}

export function makeCodecHarness(
  policy: CompiledEntityPolicy<EntityRecord>,
  command: string,
  identity: AuthzIdentity = TEST_IDENTITY,
): {
  readonly codec: CodecInstance<EntityRecord>;
  readonly scope: string;
  tokenFor(entities: readonly EntityRecord[], cas: string, view?: ViewOptions<EntityRecord>): ParsedToken;
  baselineFor(entities: readonly EntityRecord[], cas: string): BaselineEntry;
} {
  const codec = createCodec<EntityRecord>(policy, { crypto: TEST_CRYPTO, protocolVer: PROTOCOL_VERSION });
  const scope = computeScope(PROTOCOL_VERSION, command, {}, identity, codec.schemaHash);
  return {
    codec,
    scope,
    tokenFor: (entities, cas, view = {}) =>
      parseToken(
        codec.frame({
          scope,
          prev: null,
          curr: { state: codec.hashState(PROTOCOL_VERSION, entities), cas, entities },
          view,
        }).token ?? "",
      ),
    baselineFor: (entities, cas) => ({
      protocolVer: PROTOCOL_VERSION,
      scope,
      stateDigest: codec.hashState(PROTOCOL_VERSION, entities),
      cas,
      entities,
    }),
  };
}

export const commitEmpty = async (): Promise<{
  readonly kind: "committed";
  readonly cas: string;
  readonly entities: readonly EntityRecord[];
}> => ({
  kind: "committed",
  cas: "v2",
  entities: [],
});

export function shopClient(app: ReturnType<typeof createShopApp>) {
  return {
    readOrders: (sync: Record<string, unknown>, traceId: string): Promise<TransportInvocationResult> =>
      app.invoke({ command: "orders", args: {}, sync, traceId }),
    fullToken: async (traceId: string): Promise<string> =>
      (await app.invoke({ command: "orders", args: {}, sync: { format: "compact" }, traceId })).frame?.token ?? "",
    updateOrder: (args: JsonObject, sync: Record<string, unknown>, traceId: string): Promise<TransportInvocationResult> =>
      app.invoke({ command: "updateOrder", args, sync, traceId }),
  };
}
