import { UnimplementedError } from "../errors";
import type { Blake3Hasher, CryptoProvider, EntityRecord, JsonObject, ProtocolVersion } from "../schema/crypto";
import type { CompiledEntityPolicy } from "../schema/policy";
import type { FrameJsonEnvelope, FrameKind, PrecondStatus } from "./json";
import type { FieldsRegistry, ParsedToken, ViewSig } from "./token";

export interface ViewOptions<TEntity extends EntityRecord = EntityRecord> {
  readonly fields?: readonly string[] | undefined;
  readonly budget?: number | undefined;
  readonly after?: string | undefined;
  readonly format?: "compact" | "json" | "human" | undefined;
  readonly repairPrefix?: string | undefined;
  readonly priority?: ((entity: TEntity) => number) | undefined;
  readonly priorities?: Readonly<Record<string, number>> | undefined;
  readonly fieldsRegistry?: FieldsRegistry | undefined;
  readonly knownFields?: Readonly<Record<string, readonly string[]>> | undefined;
}

export interface FramePrevInput {
  readonly state: string;
  readonly cas: string;
  readonly entities: readonly EntityRecord[];
  readonly viewSig: ViewSig | null;
  readonly fieldsRegistry?: FieldsRegistry | undefined;
  readonly knownFields?: Readonly<Record<string, readonly string[]>> | undefined;
}

export interface FrameCurrInput<TEntity extends EntityRecord = EntityRecord> {
  readonly state: string;
  readonly cas: string;
  readonly entities: readonly TEntity[];
  readonly upstreamTruncated?: boolean | undefined;
}

export interface TryUnchangedInput<TEntity extends EntityRecord = EntityRecord> {
  readonly scope: string;
  readonly since: ParsedToken;
  readonly currState: string;
  readonly currCas: string;
  readonly view: ViewOptions<TEntity>;
}

export interface FrameInput<TEntity extends EntityRecord = EntityRecord> {
  readonly scope: string;
  readonly prev: FramePrevInput | null;
  readonly curr: FrameCurrInput<TEntity>;
  readonly view: ViewOptions<TEntity>;
  readonly forceSnapshot?: boolean | undefined;
}

export interface FramePlanInput<TEntity extends EntityRecord = EntityRecord> {
  readonly precond: PrecondStatus;
  readonly cas: string | null;
  readonly curr: readonly TEntity[];
  readonly next: readonly TEntity[];
  readonly view?: ViewOptions<TEntity> | undefined;
}

export interface SliceInput<TEntity extends EntityRecord = EntityRecord> {
  readonly entities: readonly EntityRecord[];
  readonly viewSig: ViewSig | null;
  readonly priority?: ((entity: TEntity) => number) | undefined;
  readonly priorities?: Readonly<Record<string, number>> | undefined;
  readonly fieldsRegistry?: FieldsRegistry | undefined;
  readonly knownFields?: Readonly<Record<string, readonly string[]>> | undefined;
}

export interface FrameResult {
  readonly kind: FrameKind;
  readonly token: string | null;
  readonly text: string;
  readonly json: string;
  readonly envelope: FrameJsonEnvelope;
  readonly sliceEntities: readonly JsonObject[];
  readonly renderEntities: readonly JsonObject[];
  readonly fieldsEntry?: readonly [string, readonly string[]] | undefined;
}

export interface AmbiguousFrameResult {
  readonly kind: "ambiguous";
  readonly token: null;
  readonly text: string;
  readonly json: string;
}

export interface CodecOptions {
  readonly crypto: CryptoProvider;
  readonly hasher?: Blake3Hasher | undefined;
  readonly protocolVer?: ProtocolVersion | undefined;
  readonly maxHop?: number | undefined;
  readonly maxDeltaFraction?: number | undefined;
  readonly fieldsRegistry?: FieldsRegistry | undefined;
  readonly knownFields?: Readonly<Record<string, readonly string[]>> | undefined;
}

export interface CodecInstance<TEntity extends EntityRecord = EntityRecord> {
  readonly schemaHash: string;
  readonly policy: CompiledEntityPolicy<TEntity>;
  readonly hashState: (protocolVer: ProtocolVersion, entities: readonly TEntity[]) => string;
  readonly tryFrameUnchanged: (input: TryUnchangedInput<TEntity>) => FrameResult | null;
  readonly frame: (input: FrameInput<TEntity>) => FrameResult;
  readonly framePlan: (input: FramePlanInput<TEntity>) => FrameResult;
  readonly slice: (input: SliceInput<TEntity>) => readonly JsonObject[];
}

export function createCodec<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  _options: CodecOptions,
): CodecInstance<TEntity> {
  return {
    schemaHash: "",
    policy,
    hashState: (_protocolVer: ProtocolVersion, _entities: readonly TEntity[]): string => {
      throw new UnimplementedError("CodecInstance.hashState");
    },
    tryFrameUnchanged: (_input: TryUnchangedInput<TEntity>): FrameResult | null => {
      throw new UnimplementedError("CodecInstance.tryFrameUnchanged");
    },
    frame: (_input: FrameInput<TEntity>): FrameResult => {
      throw new UnimplementedError("CodecInstance.frame");
    },
    framePlan: (_input: FramePlanInput<TEntity>): FrameResult => {
      throw new UnimplementedError("CodecInstance.framePlan");
    },
    slice: (_input: SliceInput<TEntity>): readonly JsonObject[] => {
      throw new UnimplementedError("CodecInstance.slice");
    },
  };
}

export function formatAmbiguousFrame(_opId: string): AmbiguousFrameResult {
  throw new UnimplementedError("formatAmbiguousFrame");
}
