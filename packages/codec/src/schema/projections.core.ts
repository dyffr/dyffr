import type { EntityRecord, JsonObject } from "../common.types";
import { UnimplementedError } from "../errors.types";
import type { CryptoProvider } from "./crypto.types";
import type { CompiledEntityPolicy } from "./policy.types";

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
