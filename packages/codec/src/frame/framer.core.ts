import { UnimplementedError } from "../errors.types";
import type { EntityRecord, JsonObject, ProtocolVersion } from "../schema/crypto.types";
import type { AmbiguousFrameResult, FrameInput, FramePlanInput, FrameResult, SliceInput, TryUnchangedInput } from "./framer.types";

export function hashCodecState<TEntity extends EntityRecord>(_protocolVer: ProtocolVersion, _entities: readonly TEntity[]): string {
  throw new UnimplementedError("CodecInstance.hashState");
}

export function tryFrameUnchanged<TEntity extends EntityRecord>(_input: TryUnchangedInput<TEntity>): FrameResult | null {
  throw new UnimplementedError("CodecInstance.tryFrameUnchanged");
}

export function frameEntities<TEntity extends EntityRecord>(_input: FrameInput<TEntity>): FrameResult {
  throw new UnimplementedError("CodecInstance.frame");
}

export function framePlanEntities<TEntity extends EntityRecord>(_input: FramePlanInput<TEntity>): FrameResult {
  throw new UnimplementedError("CodecInstance.framePlan");
}

export function sliceEntities<TEntity extends EntityRecord>(_input: SliceInput<TEntity>): readonly JsonObject[] {
  throw new UnimplementedError("CodecInstance.slice");
}

export function formatAmbiguousFrameCore(_opId: string): AmbiguousFrameResult {
  throw new UnimplementedError("formatAmbiguousFrame");
}
