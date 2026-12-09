import type {
  EntityRecord,
  TransportCapabilities,
  TransportInvocationInput,
  TransportInvocationResult,
  TransportProgressEvent,
} from "@dyffr/contracts";
import type { MutateHandlerDef, PipelineContext, QueryHandlerDef, RegisteredQueryAccessor } from "./sdk.types";

export interface PipelineDeps {
  readonly runQuery: <TEntity extends EntityRecord, TFilters extends EntityRecord>(
    ctx: PipelineContext<TEntity>,
    def: QueryHandlerDef<TEntity, TFilters>,
    input: TransportInvocationInput,
    caps: TransportCapabilities,
  ) => Promise<TransportInvocationResult>;
  readonly runMutate: <TEntity extends EntityRecord, TArgs extends EntityRecord>(
    ctx: PipelineContext<TEntity>,
    def: MutateHandlerDef<TEntity, TArgs>,
    queryRegistry: ReadonlyMap<string, RegisteredQueryAccessor>,
    input: TransportInvocationInput,
    caps: TransportCapabilities,
    onProgress?: (event: TransportProgressEvent) => void,
  ) => Promise<TransportInvocationResult>;
}

function resolveCapabilities<TEntity extends EntityRecord>(ctx: PipelineContext<TEntity>): TransportCapabilities {
  return {
    baseline: ctx.config.capabilities?.baseline ?? true,
    merkle: ctx.config.capabilities?.merkle ?? true,
    wal: ctx.config.capabilities?.wal ?? (ctx.config.store ? ctx.config.store.intents !== null : true),
    gate: ctx.config.capabilities?.gate ?? true,
  };
}

export function executeQueryPipelineCore<TEntity extends EntityRecord, TFilters extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: QueryHandlerDef<TEntity, TFilters>,
  input: TransportInvocationInput,
  deps: PipelineDeps,
): Promise<TransportInvocationResult> {
  return deps.runQuery(ctx, def, input, resolveCapabilities(ctx));
}

export function executeMutatePipelineCore<TEntity extends EntityRecord, TArgs extends EntityRecord>(
  ctx: PipelineContext<TEntity>,
  def: MutateHandlerDef<TEntity, TArgs>,
  queryRegistry: ReadonlyMap<string, RegisteredQueryAccessor>,
  input: TransportInvocationInput,
  deps: PipelineDeps,
  onProgress?: (event: TransportProgressEvent) => void,
): Promise<TransportInvocationResult> {
  return deps.runMutate(ctx, def, queryRegistry, input, resolveCapabilities(ctx), onProgress);
}
