import { createDyffrNamespaceCore } from "./app.core";
import { executeMutatePipeline, executeQueryPipeline } from "./pipeline.wire";
import { normalizeCanonicalJson } from "./query-pipeline.core";
import type { DyffrNamespace } from "./sdk.types";

export const dyffr: DyffrNamespace = createDyffrNamespaceCore({
  query: executeQueryPipeline,
  mutate: executeMutatePipeline,
  normalizeFilters: normalizeCanonicalJson,
});
