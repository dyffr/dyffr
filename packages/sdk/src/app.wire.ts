import { createDyffrNamespaceCore } from "./app.core";
import { executeMutatePipeline } from "./pipeline.wire";
import { normalizeCanonicalJson } from "./query-pipeline.core";
import { executeQueryPipeline } from "./query.wire";
import type { DyffrNamespace } from "./sdk.types";

export const dyffr: DyffrNamespace = createDyffrNamespaceCore({
  query: executeQueryPipeline,
  mutate: executeMutatePipeline,
  normalizeFilters: normalizeCanonicalJson,
});
