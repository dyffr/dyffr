import { computeSchemaHash } from "../codec/hash.wire";
import type { EntityRecord } from "../common.types";
import type { CompiledEntityPolicy } from "../schema/policy.types";
import { createCodecCore, formatAmbiguousFrameCore } from "./framer.core";
import type { AmbiguousFrameResult, CodecInstance, CodecOptions } from "./framer.types";

export function createCodec<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  options: CodecOptions,
): CodecInstance<TEntity> {
  return createCodecCore(policy, options, () => computeSchemaHash(policy, options.hasher));
}

export function formatAmbiguousFrame(opId: string): AmbiguousFrameResult {
  return formatAmbiguousFrameCore(opId);
}
