import type { EntityRecord } from "../schema/crypto.types";
import type { CompiledEntityPolicy } from "../schema/policy.types";
import { frameEntities, framePlanEntities, hashCodecState, sliceEntities, tryFrameUnchanged } from "./framer.core";
import type { CodecInstance, CodecOptions } from "./framer.types";

export function createCodec<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  _options: CodecOptions,
): CodecInstance<TEntity> {
  return {
    schemaHash: "",
    policy,
    hashState: hashCodecState,
    tryFrameUnchanged,
    frame: frameEntities,
    framePlan: framePlanEntities,
    slice: sliceEntities,
  };
}
