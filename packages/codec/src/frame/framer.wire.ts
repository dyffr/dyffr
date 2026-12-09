import type { CompiledEntityPolicy, EntityRecord } from "@dyffr/contracts";
import { computeSchemaHash } from "../codec/hash.wire";
import { createCodecCore } from "./framer.core";
import type { CodecInstance, CodecOptions } from "./framer.types";

export function createCodec<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  options: CodecOptions,
): CodecInstance<TEntity> {
  return createCodecCore(policy, options, () => computeSchemaHash(policy, options.hasher));
}
