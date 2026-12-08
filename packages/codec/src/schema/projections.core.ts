import { UnimplementedError } from "../errors.types";
import type { CryptoProvider, EntityRecord, JsonObject } from "./crypto.types";
import type { CompiledEntityPolicy } from "./policy.types";

export function projectSync<TEntity extends EntityRecord>(
  _policy: CompiledEntityPolicy<TEntity>,
  _entity: TEntity,
  _crypto: CryptoProvider,
): JsonObject {
  throw new UnimplementedError("projectSync");
}

export function projectPred<TEntity extends EntityRecord>(
  _policy: CompiledEntityPolicy<TEntity>,
  _entity: TEntity,
  _crypto: CryptoProvider,
): JsonObject {
  throw new UnimplementedError("projectPred");
}

export function projectCas<TEntity extends EntityRecord>(
  _policy: CompiledEntityPolicy<TEntity>,
  _entity: TEntity,
  _crypto: CryptoProvider,
): JsonObject {
  throw new UnimplementedError("projectCas");
}

export function projectRender<TEntity extends EntityRecord>(_policy: CompiledEntityPolicy<TEntity>, _entity: TEntity): JsonObject {
  throw new UnimplementedError("projectRender");
}

export function redactSecrets<TEntity extends EntityRecord>(_policy: CompiledEntityPolicy<TEntity>, _entity: TEntity): JsonObject {
  throw new UnimplementedError("redactSecrets");
}
