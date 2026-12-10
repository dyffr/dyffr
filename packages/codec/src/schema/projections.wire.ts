import type { CompiledEntityPolicy, CryptoProvider, EntityRecord, JsonObject } from "@dyffr/contracts";
import { classifyPath, matchesFieldPattern } from "./policy.wire";
import { projectCasCore, projectPredCore, projectRenderCore, projectSyncCore } from "./projections.core";

export function projectSync<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: EntityRecord,
  crypto: CryptoProvider,
  alreadyProjected?: boolean,
): JsonObject {
  return projectSyncCore(policy, entity, crypto, { classifyPath, matchesPattern: matchesFieldPattern }, alreadyProjected);
}

export function projectPred<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: EntityRecord,
  crypto: CryptoProvider,
  alreadyProjected?: boolean,
): JsonObject {
  return projectPredCore(policy, entity, crypto, { classifyPath, matchesPattern: matchesFieldPattern }, alreadyProjected);
}

export function projectCas<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: EntityRecord,
  crypto: CryptoProvider,
  alreadyProjected?: boolean,
): JsonObject {
  return projectCasCore(policy, entity, crypto, { classifyPath, matchesPattern: matchesFieldPattern }, alreadyProjected);
}

export function projectRender<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, entity: TEntity): JsonObject {
  return projectRenderCore(policy, entity, { classifyPath, matchesPattern: matchesFieldPattern });
}
