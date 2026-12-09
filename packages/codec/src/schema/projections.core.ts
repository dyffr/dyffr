import { type CompiledEntityPolicy, type CryptoProvider, type EntityRecord, type JsonObject, UnimplementedError } from "@dyffr/contracts";

export function projectSyncCore<TEntity extends EntityRecord>(
  _policy: CompiledEntityPolicy<TEntity>,
  _entity: TEntity,
  _crypto: CryptoProvider,
): JsonObject {
  throw new UnimplementedError("projectSync");
}

export function projectPredCore<TEntity extends EntityRecord>(
  _policy: CompiledEntityPolicy<TEntity>,
  _entity: TEntity,
  _crypto: CryptoProvider,
): JsonObject {
  throw new UnimplementedError("projectPred");
}

export function projectCasCore<TEntity extends EntityRecord>(
  _policy: CompiledEntityPolicy<TEntity>,
  _entity: TEntity,
  _crypto: CryptoProvider,
): JsonObject {
  throw new UnimplementedError("projectCas");
}

export function projectRenderCore<TEntity extends EntityRecord>(_policy: CompiledEntityPolicy<TEntity>, _entity: TEntity): JsonObject {
  throw new UnimplementedError("projectRender");
}

export function redactSecretsCore<TEntity extends EntityRecord>(_policy: CompiledEntityPolicy<TEntity>, _entity: TEntity): JsonObject {
  throw new UnimplementedError("redactSecrets");
}
