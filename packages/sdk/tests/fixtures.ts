import { createHmac } from "node:crypto";
import { type CodecInstance, type ViewOptions, computeScope, createCodec } from "@dyffr/codec";
import {
  type AuthzIdentity,
  type AxisFlags,
  type BaselineEntry,
  type CompiledEntityPolicy,
  type CryptoProvider,
  type EntityRecord,
  type JsonObject,
  type JsonSchemaSpec,
  PROTOCOL_VERSION,
  type ParsedToken,
  type StandardSchemaResult,
  type StoreBundle,
  type TransportInvocationInput,
  type TransportInvocationResult,
  encodeBase64Url,
  encodeUtf8,
} from "@dyffr/contracts";
import { parseToken } from "@dyffr/viewsig";
import type { DriverFetchResult, PipelineContext, RegisteredQueryAccessor } from "../src/sdk.types";

export const TEST_IDENTITY: AuthzIdentity = { principal: "p-test", scope: "test-scope" };
export const TEST_CRYPTO: CryptoProvider = makeMockCrypto("sdk-test");

export interface IdArgs extends EntityRecord {
  readonly id: string;
}

export const EmptyFilterSchema: JsonSchemaSpec<EntityRecord> = {
  type: "object",
  properties: {},
  decode: (v: JsonObject): StandardSchemaResult<EntityRecord> => ({ value: v }),
};

function nonEmptyStringField(v: JsonObject, key: string): string | undefined {
  const raw = v[key];
  return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}

export const IdArgsSchema: JsonSchemaSpec<IdArgs> = {
  type: "object",
  properties: { id: { type: "string" } },
  required: ["id"],
  decode: (v: JsonObject): StandardSchemaResult<IdArgs> => {
    const id = nonEmptyStringField(v, "id");
    return id !== undefined ? { value: { id } } : { issues: [{ message: "id is required", path: ["id"] }] };
  },
};

function mockDigest16(key: Uint8Array, prefix: string, message: string): string {
  const mac = new Uint8Array(createHmac("sha256", key).update(encodeUtf8(message)).digest());
  return `${prefix}:${encodeBase64Url(mac.subarray(0, 16))}`;
}

function makeMockCrypto(keySeed: string): CryptoProvider {
  const key = encodeUtf8(keySeed.padEnd(32, "0").slice(0, 32));
  return {
    hmac: (val: string, fieldPath = ""): string => mockDigest16(key, "hmac", `dyffr:v1:${fieldPath}\0${val}`),
    versionId: (val: string): string => mockDigest16(key, "ver", `dyffr:ver:v1\0${val}`),
  };
}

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

interface ShopAppLike {
  invoke(input: TransportInvocationInput): Promise<TransportInvocationResult>;
}

export interface ShopClient {
  readonly readOrders: (sync: AxisFlags, traceId: string) => Promise<TransportInvocationResult>;
  readonly fullToken: (traceId: string) => Promise<string>;
  readonly updateOrder: (args: JsonObject, sync: AxisFlags, traceId: string) => Promise<TransportInvocationResult>;
}

export function shopClient(app: ShopAppLike): ShopClient {
  return {
    readOrders: (sync, traceId) => app.invoke({ command: "orders", args: {}, sync, traceId }),
    fullToken: async (traceId) =>
      (await app.invoke({ command: "orders", args: {}, sync: { format: "compact" }, traceId })).frame?.token ?? "",
    updateOrder: (args, sync, traceId) => app.invoke({ command: "updateOrder", args, sync, traceId }),
  };
}
