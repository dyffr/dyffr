import {
  type AuthzIdentity,
  CodecError,
  type CompiledEntityPolicy,
  type EntityPolicyConfig,
  type EntityRecord,
  type SchemaSource,
  UnimplementedError,
  bindEntityPolicy,
  extractJsonSchema,
  validateWithSchema,
} from "@dyffr/codec";
import {
  type FsStoreOptions,
  type IntentStore,
  type MemoryStoreOptions,
  type StoreBundle,
  createFsStore,
  createMemoryStore,
} from "@dyffr/store";
import type {
  TransportApp,
  TransportCapabilities,
  TransportCommandSpec,
  TransportInvocationInput,
  TransportInvocationResult,
  TransportProgressEvent,
} from "@dyffr/viewsig";
import {
  type AppBuilderConfig,
  type MutateHandlerDef,
  type QueryHandlerDef,
  type RegisteredQueryAccessor,
  type RequestAuthContext,
  executeMutatePipeline,
  executeQueryPipeline,
} from "./pipeline";

export interface StoreAutoOptions {
  readonly cacheDir?: string | undefined;
  readonly stateDir?: string | undefined;
  readonly maxBytes?: number | undefined;
  readonly ttlMs?: number | undefined;
}

export interface StoreFactory {
  auto(binName: string, options?: StoreAutoOptions): StoreBundle;
  fs(options: FsStoreOptions): StoreBundle;
  memory(options?: MemoryStoreOptions): StoreBundle;
}

export const Store: StoreFactory = {
  auto: (binName: string, options?: StoreAutoOptions): StoreBundle => {
    let cached: StoreBundle | null = null;
    const getStore = (): StoreBundle => {
      if (!cached) {
        cached = createFsStore({
          binName,
          cacheDir: options?.cacheDir,
          stateDir: options?.stateDir,
          maxBytes: options?.maxBytes,
          ttlMs: options?.ttlMs,
        });
      }
      return cached;
    };
    const getIntents = (): IntentStore => {
      const intents = getStore().intents;
      if (!intents) throw new UnimplementedError(`Store.auto(${binName}).intents`);
      return intents;
    };
    return {
      baselines: {
        getBaseline: (ver, scopeOrPrefix, stateOrPrefix) => getStore().baselines.getBaseline(ver, scopeOrPrefix, stateOrPrefix),
        putBaseline: (entry) => getStore().baselines.putBaseline(entry),
        getScopeMeta: (ver, scopeOrPrefix) => getStore().baselines.getScopeMeta(ver, scopeOrPrefix),
        putScopeMeta: (ver, scope, meta) => getStore().baselines.putScopeMeta(ver, scope, meta),
        sweep: (maxBytes, ttlMs) => getStore().baselines.sweep?.(maxBytes, ttlMs) ?? Promise.resolve(0),
      },
      intents: {
        getIntent: (ver, scope, opId) => getIntents().getIntent(ver, scope, opId),
        putIntentPending: (record) => getIntents().putIntentPending(record),
        finalizeIntent: (ver, scope, opId, update) => getIntents().finalizeIntent(ver, scope, opId, update),
      },
      crypto: {
        hmac: (value: string, fieldPath?: string): string => getStore().crypto.hmac(value, fieldPath),
        versionId: (value: string): string => getStore().crypto.versionId?.(value) ?? getStore().crypto.hmac(value),
      },
    };
  },
  fs: (options: FsStoreOptions): StoreBundle => createFsStore(options),
  memory: (options?: MemoryStoreOptions): StoreBundle => createMemoryStore(options),
};

export type SdkApp = TransportApp;

export interface DyffrAppBuilder<TEntity extends EntityRecord = EntityRecord> extends SdkApp {
  authz(fn: (ctx: RequestAuthContext) => Promise<AuthzIdentity>): DyffrAppBuilder<TEntity>;
  entity<TNextEntity extends EntityRecord>(policy: CompiledEntityPolicy<TNextEntity>): DyffrAppBuilder<TNextEntity>;
  query<TFilters extends EntityRecord>(name: string, def: QueryHandlerDef<TEntity, TFilters>): DyffrAppBuilder<TEntity>;
  mutate<TArgs extends EntityRecord>(name: string, def: MutateHandlerDef<TEntity, TArgs>): DyffrAppBuilder<TEntity>;
}

interface QueryRunner {
  readonly spec: () => TransportCommandSpec;
  readonly accessor: RegisteredQueryAccessor;
  readonly invoke: (
    config: AppBuilderConfig,
    authz: (ctx: RequestAuthContext) => Promise<AuthzIdentity>,
    input: TransportInvocationInput,
    onProgress?: (event: TransportProgressEvent) => void,
  ) => Promise<TransportInvocationResult>;
}

interface MutateRunner {
  readonly spec: () => TransportCommandSpec;
  readonly invoke: (
    config: AppBuilderConfig,
    authz: (ctx: RequestAuthContext) => Promise<AuthzIdentity>,
    queries: ReadonlyMap<string, QueryRunner>,
    input: TransportInvocationInput,
    onProgress?: (event: TransportProgressEvent) => void,
  ) => Promise<TransportInvocationResult>;
}

interface BuilderState<TEntity extends EntityRecord> {
  readonly config: AppBuilderConfig;
  readonly capabilities: TransportCapabilities;
  readonly authzFn: (ctx: RequestAuthContext) => Promise<AuthzIdentity>;
  readonly policy?: CompiledEntityPolicy<TEntity> | undefined;
  readonly queries: ReadonlyMap<string, QueryRunner>;
  readonly mutates: ReadonlyMap<string, MutateRunner>;
}

function buildCommandSpec(
  name: string,
  kind: "query" | "mutate",
  schema: SchemaSource<EntityRecord>,
  description: string | undefined,
  requireOpId: boolean,
): TransportCommandSpec {
  const inputSchema = extractJsonSchema(schema);
  return {
    name,
    kind,
    description,
    inputSchema,
    requireOpId,
    argKeys: Object.keys(inputSchema.properties),
  };
}

function createBuilder<TEntity extends EntityRecord>(state: BuilderState<TEntity>): DyffrAppBuilder<TEntity> {
  return {
    name: state.config.name,
    version: state.config.version,
    capabilities: state.capabilities,
    get commands(): readonly TransportCommandSpec[] {
      const specs: TransportCommandSpec[] = [];
      for (const query of state.queries.values()) specs.push(query.spec());
      for (const mutate of state.mutates.values()) specs.push(mutate.spec());
      return specs;
    },
    authz: (fn) => createBuilder({ ...state, authzFn: fn }),
    entity: <TNextEntity extends EntityRecord>(policy: CompiledEntityPolicy<TNextEntity>) =>
      createBuilder<TNextEntity>({ ...state, policy }),
    query: <TFilters extends EntityRecord>(name: string, def: QueryHandlerDef<TEntity, TFilters>) => {
      const policy = state.policy;
      if (!policy) throw new CodecError("INVALID_POLICY", `Query "${name}" requires an active entity policy`);
      const priorityFn = def.priority;
      const computePriorities = priorityFn
        ? (entities: readonly EntityRecord[]): Readonly<Record<string, number>> => {
            const scores: Record<string, number> = {};
            for (const entity of entities) {
              const key = entity[policy.keyField];
              if (typeof key === "string") scores[key] = priorityFn(entity as TEntity);
            }
            return scores;
          }
        : undefined;
      const nextQueries = new Map(state.queries);
      nextQueries.set(name, {
        spec: () => buildCommandSpec(name, "query", def.filters as SchemaSource<EntityRecord>, def.description, false),
        accessor: {
          policy,
          priority: priorityFn ? (entity: EntityRecord): number => priorityFn(entity as TEntity) : undefined,
          computePriorities,
          fetch: async (rawFilters, keys, ifNoneMatchCas) => {
            const parsed = await validateWithSchema(def.filters, rawFilters);
            if (parsed.issues) {
              throw new CodecError("INVALID_POLICY", parsed.issues[0]?.message ?? `Invalid filters for "${name}"`);
            }
            return def.fetch({ filters: parsed.value, keys, ifNoneMatchCas });
          },
          hooks: {
            fetchBaseline: def.fetchBaseline,
            assertVisibility: def.assertVisibility,
            resolveScopeMeta: def.resolveScopeMeta,
          },
        },
        invoke: (config, authz, input, onProgress) => executeQueryPipeline({ config, policy, authz }, def, input, onProgress),
      });
      return createBuilder({ ...state, queries: nextQueries });
    },
    mutate: <TArgs extends EntityRecord>(name: string, def: MutateHandlerDef<TEntity, TArgs>) => {
      const policy = state.policy;
      if (!policy) throw new CodecError("INVALID_POLICY", `Mutate "${name}" requires an active entity policy`);
      const nextMutates = new Map(state.mutates);
      nextMutates.set(name, {
        spec: () => buildCommandSpec(name, "mutate", def.args as SchemaSource<EntityRecord>, def.description, def.requireOpId ?? false),
        invoke: (config, authz, queries, input, onProgress) => {
          const readRegistry = new Map<string, RegisteredQueryAccessor>();
          for (const [queryName, runner] of queries) readRegistry.set(queryName, runner.accessor);
          return executeMutatePipeline({ config, policy, authz }, def, readRegistry, input, onProgress);
        },
      });
      return createBuilder({ ...state, mutates: nextMutates });
    },
    invoke: (input: TransportInvocationInput, onProgress?: (event: TransportProgressEvent) => void): Promise<TransportInvocationResult> => {
      const query = state.queries.get(input.command);
      if (query) return query.invoke(state.config, state.authzFn, input, onProgress);
      const mutate = state.mutates.get(input.command);
      if (mutate) return mutate.invoke(state.config, state.authzFn, state.queries, input, onProgress);
      return Promise.resolve({
        outcome: "ERROR",
        exitCode: 1,
        error: { code: "UNKNOWN_COMMAND", retryable: false, trace_id: input.traceId, hint: `Unknown command: ${input.command}` },
      });
    },
  };
}

export interface DyffrNamespace {
  bind<TEntity extends EntityRecord>(
    name: string,
    config: EntityPolicyConfig<TEntity>,
    knownPaths?: readonly string[],
  ): CompiledEntityPolicy<TEntity>;
  app(config: AppBuilderConfig): DyffrAppBuilder<EntityRecord>;
}

export const dyffr: DyffrNamespace = {
  bind: <TEntity extends EntityRecord>(
    name: string,
    config: EntityPolicyConfig<TEntity>,
    knownPaths?: readonly string[],
  ): CompiledEntityPolicy<TEntity> => bindEntityPolicy(name, config, knownPaths),
  app: (config: AppBuilderConfig): DyffrAppBuilder<EntityRecord> =>
    createBuilder<EntityRecord>({
      config,
      capabilities: {
        baseline: config.capabilities?.baseline ?? true,
        merkle: config.capabilities?.merkle ?? true,
        wal: config.capabilities?.wal ?? true,
        gate: config.capabilities?.gate ?? true,
      },
      authzFn: () => {
        throw new UnimplementedError("SdkApp.authz");
      },
      queries: new Map(),
      mutates: new Map(),
    }),
};

export { UnimplementedError } from "@dyffr/codec";
export type {
  DriverFetchParams,
  DriverFetchResult,
  DriverMutateParams,
  DriverNotModified,
  DriverReadHooks,
  DriverSnapshot,
  DyffrDriver,
} from "./driver";
export {
  type AppBuilderConfig,
  executeMutatePipeline,
  executeQueryPipeline,
  type MutateHandlerDef,
  type MutateRunParams,
  type PipelineContext,
  type QueryHandlerDef,
  type RegisteredQueryAccessor,
  type RequestAuthContext,
} from "./pipeline";
