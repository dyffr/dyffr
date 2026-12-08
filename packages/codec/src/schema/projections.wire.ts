import type { CompiledEntityPolicy, CryptoProvider, EntityRecord, JsonObject } from "@dyffr/contracts";
import { projectCasCore, projectPredCore, projectRenderCore, projectSyncCore, redactSecretsCore } from "./projections.core";

export function projectSync<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: TEntity,
  crypto: CryptoProvider,
): JsonObject {
  return projectSyncCore(policy, entity, crypto);
}

export function projectPred<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: TEntity,
  crypto: CryptoProvider,
): JsonObject {
  return projectPredCore(policy, entity, crypto);
}

export function projectCas<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: TEntity,
  crypto: CryptoProvider,
): JsonObject {
  return projectCasCore(policy, entity, crypto);
}

export function projectRender<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, entity: TEntity): JsonObject {
  return projectRenderCore(policy, entity);
}

export function redactSecrets<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, entity: TEntity): JsonObject {
  return redactSecretsCore(policy, entity);
}
