import type {
  AuthzIdentity,
  Blake3Hasher,
  CompiledEntityPolicy,
  CryptoProvider,
  EntityPolicyConfig,
  EntityRecord,
  FieldsRegistry,
  JsonObject,
  ProtocolVersion,
  SchemaSource,
} from "@dyffr/codec";
import type { GateConfig, GatePollResult } from "@dyffr/gate";
import type { MerkleAttestation } from "@dyffr/merkle";
import type { FsStoreOptions, MemoryStoreOptions, StoreBundle } from "@dyffr/store";
import type {
  ScopeMetadata,
  TransportApp,
  TransportCapabilities,
  TransportInvocationInput,
  TransportInvocationResult,
  TransportProgressEvent,
  ViewSig,
} from "@dyffr/viewsig";
import type { MutateOutcome, WalConfig } from "@dyffr/wal";

export interface DriverSnapshot<TEntity extends EntityRecord = EntityRecord> {
  readonly entities: readonly TEntity[];
  readonly cas: string;
  readonly upstreamTruncated?: boolean | undefined;
}

export interface DriverNotModified {
  readonly notModified: true;
}

export type DriverFetchResult<TEntity extends EntityRecord = EntityRecord> = DriverSnapshot<TEntity> | DriverNotModified;

export interface DriverFetchParams<TFilters extends EntityRecord = EntityRecord> {
  readonly filters: TFilters;
  readonly keys?: readonly string[] | undefined;
  readonly ifNoneMatchCas?: string | undefined;
}

export interface DriverMutateParams<TArgs extends EntityRecord = EntityRecord> {
  readonly cmd: string;
  readonly args: TArgs;
  readonly opId: string | null;
  readonly expectedCas: string | null;
}

export interface DriverReadHooks<TEntity extends EntityRecord = EntityRecord> {
  readonly fetchBaseline?: ((ver: ProtocolVersion, scope: string, stateDigest: string) => Promise<readonly TEntity[] | null>) | undefined;
  readonly assertVisibility?: ((scope: string, viewSig: ViewSig | null, targetKeys: readonly string[]) => Promise<boolean>) | undefined;
  readonly resolveScopeMeta?: ((scope: string) => Promise<ScopeMetadata | null>) | undefined;
}

export interface DyffrDriver<
  TEntity extends EntityRecord = EntityRecord,
  TFilters extends EntityRecord = EntityRecord,
  TArgs extends EntityRecord = EntityRecord,
> extends DriverReadHooks<TEntity> {
  readonly resolveAuthz: () => Promise<AuthzIdentity>;
  readonly fetch: (params: DriverFetchParams<TFilters>) => Promise<DriverFetchResult<TEntity>>;
  readonly mutate?: ((params: DriverMutateParams<TArgs>) => Promise<MutateOutcome>) | undefined;
  readonly reconcile?: ((opId: string) => Promise<DriverSnapshot<TEntity> | null>) | undefined;
}

export interface RequestAuthContext {
  readonly headers: Readonly<Record<string, string>>;
  readonly authHeader?: string | undefined;
  readonly traceId: string;
}

export interface AppBuilderConfig {
  readonly name: string;
  readonly version: ProtocolVersion;
  readonly store?: StoreBundle | undefined;
  readonly hooks?: DriverReadHooks<EntityRecord> | undefined;
  readonly capabilities?: Partial<TransportCapabilities> | undefined;
  readonly wal?: WalConfig | undefined;
  readonly gate?: GateConfig | undefined;
  readonly crypto?: CryptoProvider | undefined;
  readonly hasher?: Blake3Hasher | undefined;
  readonly maxHop?: number | undefined;
  readonly maxDeltaFraction?: number | undefined;
  readonly fieldsRegistry?: FieldsRegistry | undefined;
}

export interface QueryHandlerDef<TEntity extends EntityRecord, TFilters extends EntityRecord> extends DriverReadHooks<TEntity> {
  readonly filters: SchemaSource<TFilters>;
  readonly description?: string | undefined;
  readonly priority?: ((entity: TEntity) => number) | undefined;
  readonly fetch: (params: DriverFetchParams<TFilters>) => Promise<DriverFetchResult<TEntity>>;
}

export interface MutateRunParams<TArgs extends EntityRecord> {
  readonly args: TArgs;
  readonly cas: string | null;
  readonly opId: string | null;
}

export interface MutateHandlerDef<TEntity extends EntityRecord, TArgs extends EntityRecord> {
  readonly args: SchemaSource<TArgs>;
  readonly description?: string | undefined;
  readonly readScope: string;
  readonly writeScope: (args: TArgs) => EntityRecord;
  readonly targetKey: (args: TArgs) => string;
  readonly requiredFields?: ((args: TArgs) => readonly string[]) | undefined;
  readonly requireOpId?: boolean | undefined;
  readonly run: (params: MutateRunParams<TArgs>) => Promise<MutateOutcome>;
  readonly reconcile?: ((params: { readonly opId: string }) => Promise<DriverSnapshot<TEntity> | null>) | undefined;
}

export interface PipelineContext<TEntity extends EntityRecord = EntityRecord> {
  readonly config: AppBuilderConfig;
  readonly policy: CompiledEntityPolicy<TEntity>;
  readonly authz: (ctx: RequestAuthContext) => Promise<AuthzIdentity>;
  readonly lastAttestation?: MerkleAttestation | undefined;
  readonly lastGateResult?: GatePollResult<TEntity> | undefined;
}

export type QueryPipelineFn = <TEntity extends EntityRecord, TFilters extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: QueryHandlerDef<TEntity, TFilters>,
  input: TransportInvocationInput,
  onProgress?: (event: TransportProgressEvent) => void,
) => Promise<TransportInvocationResult>;

export type MutatePipelineFn = <TEntity extends EntityRecord, TArgs extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: MutateHandlerDef<TEntity, TArgs>,
  queryRegistry: ReadonlyMap<string, RegisteredQueryAccessor>,
  input: TransportInvocationInput,
  onProgress?: (event: TransportProgressEvent) => void,
) => Promise<TransportInvocationResult>;

export interface RegisteredQueryAccessor {
  readonly policy: CompiledEntityPolicy<EntityRecord>;
  readonly priority?: ((entity: EntityRecord) => number) | undefined;
  readonly computePriorities?: ((entities: readonly EntityRecord[]) => Readonly<Record<string, number>>) | undefined;
  readonly fetch: (filters: JsonObject, keys?: readonly string[], ifNoneMatchCas?: string) => Promise<DriverFetchResult<EntityRecord>>;
  readonly hooks: DriverReadHooks<EntityRecord>;
}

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

export type SdkApp = TransportApp;

export interface DyffrAppBuilder<TEntity extends EntityRecord = EntityRecord> extends SdkApp {
  authz(fn: (ctx: RequestAuthContext) => Promise<AuthzIdentity>): DyffrAppBuilder<TEntity>;
  entity<TNextEntity extends EntityRecord>(policy: CompiledEntityPolicy<TNextEntity>): DyffrAppBuilder<TNextEntity>;
  query<TFilters extends EntityRecord>(name: string, def: QueryHandlerDef<TEntity, TFilters>): DyffrAppBuilder<TEntity>;
  mutate<TArgs extends EntityRecord>(name: string, def: MutateHandlerDef<TEntity, TArgs>): DyffrAppBuilder<TEntity>;
}

export interface DyffrNamespace {
  bind<TEntity extends EntityRecord>(
    name: string,
    config: EntityPolicyConfig<TEntity>,
    knownPaths?: readonly string[],
  ): CompiledEntityPolicy<TEntity>;
  app(config: AppBuilderConfig): DyffrAppBuilder<EntityRecord>;
}
