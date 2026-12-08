import {
  type AuthzIdentity,
  type CompiledEntityPolicy,
  type EntityRecord,
  type JsonObject,
  type ProtocolVersion,
  type SchemaSource,
  UnimplementedError,
} from "@dyffr/codec";
import type { GateConfig, GatePollResult } from "@dyffr/gate";
import type { MerkleAttestation } from "@dyffr/merkle";
import type { StoreBundle } from "@dyffr/store";
import type { TransportCapabilities, TransportInvocationInput, TransportInvocationResult, TransportProgressEvent } from "@dyffr/viewsig";
import type { MutateOutcome, WalConfig } from "@dyffr/wal";
import type { DriverFetchParams, DriverFetchResult, DriverReadHooks, DriverSnapshot } from "./driver";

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

export interface RegisteredQueryAccessor {
  readonly policy: CompiledEntityPolicy<EntityRecord>;
  readonly priority?: ((entity: EntityRecord) => number) | undefined;
  readonly computePriorities?: ((entities: readonly EntityRecord[]) => Readonly<Record<string, number>>) | undefined;
  readonly fetch: (filters: JsonObject, keys?: readonly string[], ifNoneMatchCas?: string) => Promise<DriverFetchResult<EntityRecord>>;
  readonly hooks: DriverReadHooks<EntityRecord>;
}

export function executeQueryPipeline<TEntity extends EntityRecord, TFilters extends EntityRecord>(
  _ctx: PipelineContext<TEntity>,
  _def: QueryHandlerDef<TEntity, TFilters>,
  _input: TransportInvocationInput,
  _onProgress?: (event: TransportProgressEvent) => void,
): Promise<TransportInvocationResult> {
  throw new UnimplementedError("executeQueryPipeline");
}

export function executeMutatePipeline<TEntity extends EntityRecord, TArgs extends EntityRecord>(
  _ctx: PipelineContext<TEntity>,
  _def: MutateHandlerDef<TEntity, TArgs>,
  _queryRegistry: ReadonlyMap<string, RegisteredQueryAccessor>,
  _input: TransportInvocationInput,
  _onProgress?: (event: TransportProgressEvent) => void,
): Promise<TransportInvocationResult> {
  throw new UnimplementedError("executeMutatePipeline");
}
