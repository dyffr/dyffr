import { UnimplementedError } from "../errors";
import type { Blake3Hasher, CryptoProvider, EntityRecord, JsonObject, ProtocolVersion } from "../schema/crypto";
import type { CompiledEntityPolicy } from "../schema/policy";
import type { FrameJsonEnvelope, FrameKind } from "./json";

export interface ViewSigData {
  readonly fieldsTag?: string | undefined;
  readonly afterKey?: string | undefined;
  readonly cutKey?: string | undefined;
  readonly hop: number;
}

export interface TokenData {
  readonly scope: string | null;
  readonly state: string;
  readonly cas: string;
  readonly viewSig: ViewSigData | null;
}

export interface ViewOptions<TEntity extends EntityRecord = EntityRecord> {
  readonly fields?: readonly string[] | undefined;
  readonly budget?: number | undefined;
  readonly after?: string | undefined;
  readonly format?: "compact" | "json" | "human" | undefined;
  readonly repairPrefix?: string | undefined;
  readonly priority?: ((entity: TEntity) => number) | undefined;
}

export interface FramePrevInput {
  readonly state: string;
  readonly cas: string;
  readonly entities: readonly EntityRecord[];
  readonly viewSig: ViewSigData | null;
}

export interface FrameCurrInput<TEntity extends EntityRecord = EntityRecord> {
  readonly state: string;
  readonly cas: string;
  readonly entities: readonly TEntity[];
  readonly upstreamTruncated?: boolean | undefined;
}

export interface TryUnchangedInput<TEntity extends EntityRecord = EntityRecord> {
  readonly scope: string;
  readonly since: TokenData;
  readonly currState: string;
  readonly currCas: string;
  readonly view: ViewOptions<TEntity>;
}

export interface FrameInput<TEntity extends EntityRecord = EntityRecord> {
  readonly scope: string;
  readonly prev: FramePrevInput | null;
  readonly curr: FrameCurrInput<TEntity>;
  readonly view: ViewOptions<TEntity>;
}

export interface FrameResult {
  readonly kind: FrameKind;
  readonly token: string | null;
  readonly text: string;
  readonly json: string;
  readonly envelope: FrameJsonEnvelope;
  readonly renderEntities: readonly JsonObject[];
}

export interface CodecOptions {
  readonly crypto: CryptoProvider;
  readonly hasher?: Blake3Hasher | undefined;
  readonly protocolVer?: ProtocolVersion | undefined;
}

export interface CodecInstance<TEntity extends EntityRecord = EntityRecord> {
  readonly schemaHash: string;
  readonly policy: CompiledEntityPolicy<TEntity>;
  readonly hashState: (protocolVer: ProtocolVersion, entities: readonly TEntity[]) => string;
  readonly tryFrameUnchanged: (input: TryUnchangedInput<TEntity>) => FrameResult | null;
  readonly frame: (input: FrameInput<TEntity>) => FrameResult;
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
  };
}
