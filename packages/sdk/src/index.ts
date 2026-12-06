import {
  type AuthzIdentity,
  type CompiledEntityPolicy,
  type EntityPolicyConfig,
  type EntityRecord,
  UnimplementedError,
  bindEntityPolicy,
} from "@dyffr/codec";
import { type FsStoreOptions, type MemoryStoreOptions, type StoreBundle, createFsStore, createMemoryStore } from "@dyffr/store";
import type {
  TransportApp,
  TransportCapabilities,
  TransportCommandSpec,
  TransportInvocationInput,
  TransportInvocationResult,
  TransportProgressEvent,
} from "@dyffr/viewsig";
import type { AppBuilderConfig, MutateHandlerDef, QueryHandlerDef, RequestAuthContext } from "./pipeline";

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
  auto: (binName: string, options?: StoreAutoOptions): StoreBundle => ({
    baselines: {
      getBaseline: (_ver, _scope, _stateOrPrefix) => {
        throw new UnimplementedError(`Store.auto(${binName}).getBaseline`);
      },
      putBaseline: (_entry) => {
        throw new UnimplementedError(`Store.auto(${binName}).putBaseline`);
      },
      getScopeMeta: (_ver, _scopeOrPrefix) => {
        throw new UnimplementedError(`Store.auto(${binName}).getScopeMeta`);
      },
      putScopeMeta: (_ver, _scope, _meta) => {
        throw new UnimplementedError(`Store.auto(${binName}).putScopeMeta`);
      },
    },
    intents: null,
    crypto: {
      hmac: (_value: string): string => {
        throw new UnimplementedError(`Store.auto(${binName}:${options?.cacheDir ?? "default"}).hmac`);
      },
    },
  }),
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

interface BuilderState<TEntity extends EntityRecord> {
  readonly config: AppBuilderConfig;
  readonly capabilities: TransportCapabilities;
  readonly authzFn: (ctx: RequestAuthContext) => Promise<AuthzIdentity>;
  readonly policy?: CompiledEntityPolicy<TEntity> | undefined;
  readonly commands: readonly TransportCommandSpec[];
}

function createBuilder<TEntity extends EntityRecord>(state: BuilderState<TEntity>): DyffrAppBuilder<TEntity> {
  return {
    name: state.config.name,
    version: state.config.version,
    capabilities: state.capabilities,
    commands: state.commands,
    authz: (fn) => createBuilder({ ...state, authzFn: fn }),
    entity: <TNextEntity extends EntityRecord>(policy: CompiledEntityPolicy<TNextEntity>) =>
      createBuilder<TNextEntity>({ ...state, policy }),
    query: <TFilters extends EntityRecord>(name: string, def: QueryHandlerDef<TEntity, TFilters>) => {
      const spec: TransportCommandSpec = {
        name,
        kind: "query",
        description: def.description,
        inputSchema: { type: "object", properties: {} },
        requireOpId: false,
        argKeys: [],
      };
      return createBuilder({ ...state, commands: state.commands.concat([spec]) });
    },
    mutate: <TArgs extends EntityRecord>(name: string, def: MutateHandlerDef<TEntity, TArgs>) => {
      const spec: TransportCommandSpec = {
        name,
        kind: "mutate",
        description: def.description,
        inputSchema: { type: "object", properties: {} },
        requireOpId: def.requireOpId ?? false,
        argKeys: [],
      };
      return createBuilder({ ...state, commands: state.commands.concat([spec]) });
    },
    invoke: (
      _input: TransportInvocationInput,
      _onProgress?: (event: TransportProgressEvent) => void,
    ): Promise<TransportInvocationResult> => {
      throw new UnimplementedError(`SdkApp(${state.config.name}).invoke`);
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
      commands: [],
    }),
};

export { UnimplementedError } from "@dyffr/codec";
export type {
  DriverFetchParams,
  DriverFetchResult,
  DriverMutateParams,
  DriverNotModified,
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
  type RequestAuthContext,
} from "./pipeline";
