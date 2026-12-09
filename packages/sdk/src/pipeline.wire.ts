import { executeMutatePipelineCore, executeQueryPipelineCore } from "./pipeline.core";
import type { MutatePipelineFn, QueryPipelineFn } from "./sdk.types";

export const executeQueryPipeline: QueryPipelineFn = (ctx, def, input, onProgress) => executeQueryPipelineCore(ctx, def, input, onProgress);

export const executeMutatePipeline: MutatePipelineFn = (ctx, def, queryRegistry, input, onProgress) =>
  executeMutatePipelineCore(ctx, def, queryRegistry, input, onProgress);
