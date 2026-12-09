import { createDyffrNamespaceCore } from "./app.core";
import { executeMutatePipeline, executeQueryPipeline } from "./pipeline.wire";
import type { DyffrNamespace } from "./sdk.types";

export const dyffr: DyffrNamespace = createDyffrNamespaceCore({
  query: executeQueryPipeline,
  mutate: executeMutatePipeline,
});
