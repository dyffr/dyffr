import type { CompiledEntityPolicy, CryptoProvider, EntityRecord, JsonObject } from "@dyffr/contracts";
import { classifyPath, matchesFieldPattern } from "./policy.wire";
import { projectCasCore, projectPredCore, projectRenderCore, projectSyncCore, redactSecretsCore } from "./projections.core";

export function projectSync<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: EntityRecord,
  crypto: CryptoProvider,
): JsonObject {
  return projectSyncCore(policy, entity, crypto, { classifyPath, matchesPattern: matchesFieldPattern });
}

export function projectPred<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: EntityRecord,
  crypto: CryptoProvider,
): JsonObject {
  return projectPredCore(policy, entity, crypto, { classifyPath, matchesPattern: matchesFieldPattern });
}

export function projectCas<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: EntityRecord,
  crypto: CryptoProvider,
): JsonObject {
  return projectCasCore(policy, entity, crypto, { classifyPath, matchesPattern: matchesFieldPattern });
}

export function projectRender<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, entity: TEntity): JsonObject {
  return projectRenderCore(policy, entity, { classifyPath, matchesPattern: matchesFieldPattern });
}

export function redactSecrets<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, entity: EntityRecord): JsonObject {
  return redactSecretsCore(policy, entity, { classifyPath, matchesPattern: matchesFieldPattern });
}
