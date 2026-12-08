import type { EntityRecord, JsonObject, ProtocolVersion } from "../common.types";
import { UnimplementedError } from "../errors.types";
import type { CompiledEntityPolicy } from "../schema/policy.types";
import type {
  AmbiguousFrameResult,
  CodecInstance,
  CodecOptions,
  FrameInput,
  FramePlanInput,
  FrameResult,
  SliceInput,
  TryUnchangedInput,
} from "./framer.types";

interface CodecCoreContext<TEntity extends EntityRecord> {
  readonly policy: CompiledEntityPolicy<TEntity>;
  readonly options: CodecOptions;
}

function hashCodecStateCore<TEntity extends EntityRecord>(
  _ctx: CodecCoreContext<TEntity>,
  _protocolVer: ProtocolVersion,
  _entities: readonly TEntity[],
): string {
  throw new UnimplementedError("CodecInstance.hashState");
}

function tryFrameUnchangedCore<TEntity extends EntityRecord>(
  _ctx: CodecCoreContext<TEntity>,
  _input: TryUnchangedInput<TEntity>,
): FrameResult | null {
  throw new UnimplementedError("CodecInstance.tryFrameUnchanged");
}

function frameEntitiesCore<TEntity extends EntityRecord>(_ctx: CodecCoreContext<TEntity>, _input: FrameInput<TEntity>): FrameResult {
  throw new UnimplementedError("CodecInstance.frame");
}

function framePlanEntitiesCore<TEntity extends EntityRecord>(
  _ctx: CodecCoreContext<TEntity>,
  _input: FramePlanInput<TEntity>,
): FrameResult {
  throw new UnimplementedError("CodecInstance.framePlan");
}

function sliceEntitiesCore<TEntity extends EntityRecord>(
  _ctx: CodecCoreContext<TEntity>,
  _input: SliceInput<TEntity>,
): readonly JsonObject[] {
  throw new UnimplementedError("CodecInstance.slice");
}

export function createCodecCore<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  options: CodecOptions,
  computeSchemaHash: () => string,
): CodecInstance<TEntity> {
  const ctx: CodecCoreContext<TEntity> = { policy, options };
  return {
    get schemaHash(): string {
      return computeSchemaHash();
    },
    policy,
    hashState: (protocolVer, entities) => hashCodecStateCore(ctx, protocolVer, entities),
    tryFrameUnchanged: (input) => tryFrameUnchangedCore(ctx, input),
    frame: (input) => frameEntitiesCore(ctx, input),
    framePlan: (input) => framePlanEntitiesCore(ctx, input),
    slice: (input) => sliceEntitiesCore(ctx, input),
  };
}

export function formatAmbiguousFrameCore(_opId: string): AmbiguousFrameResult {
  throw new UnimplementedError("formatAmbiguousFrame");
}
