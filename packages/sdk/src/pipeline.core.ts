import { type EntityRecord, UnimplementedError } from "@dyffr/codec";
import type { TransportInvocationInput, TransportInvocationResult, TransportProgressEvent } from "@dyffr/viewsig";
import type { MutateHandlerDef, PipelineContext, QueryHandlerDef, RegisteredQueryAccessor } from "./sdk.types";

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
