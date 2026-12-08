import { createDyffrNamespaceCore } from "./app.core";
import { executeMutatePipelineCore, executeQueryPipelineCore } from "./pipeline.core";
import type { DyffrNamespace } from "./sdk.types";

export const dyffr: DyffrNamespace = createDyffrNamespaceCore({
  query: executeQueryPipelineCore,
  mutate: executeMutatePipelineCore,
});
