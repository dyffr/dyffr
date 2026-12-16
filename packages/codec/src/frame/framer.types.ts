import type {
  Blake3Hasher,
  CompiledEntityPolicy,
  CryptoProvider,
  DiffOp,
  EntityPriority,
  EntityRecord,
  EntitySnapshot,
  FieldsLookup,
  FrameJsonEnvelope,
  FrameKind,
  FramePayload,
  JsonObject,
  ParsedToken,
  PrecondStatus,
  ProtocolVersion,
  ViewSig,
} from "@dyffr/contracts";
import type { OrderedItem } from "./slicer.types";

export interface ViewOptions<TEntity extends EntityRecord = EntityRecord> {
  readonly fields?: readonly string[] | undefined;
  readonly budget?: number | undefined;
  readonly after?: string | undefined;
  readonly cutKey?: string | undefined;
  readonly format?: "compact" | "json" | "human" | undefined;
  readonly repairPrefix?: string | undefined;
  readonly priority?: EntityPriority<TEntity> | undefined;
  readonly fieldsRegistry?: FieldsLookup | undefined;
}

export interface FramePrevInput {
  readonly state: string;
  readonly cas: string;
  readonly entities: readonly EntityRecord[];
  readonly viewSig: ViewSig | null;
  readonly fieldsRegistry?: FieldsLookup | undefined;
  readonly alreadyProjected?: boolean | undefined;
}

export interface FrameCurrInput<TEntity extends EntityRecord = EntityRecord> extends EntitySnapshot<TEntity> {
  readonly state: string;
  readonly alreadyProjected?: boolean | undefined;
}

export interface TryUnchangedInput<TEntity extends EntityRecord = EntityRecord> {
  readonly scope: string;
  readonly since: ParsedToken;
  readonly currState: string;
  readonly currCas: string;
  readonly view: ViewOptions<TEntity>;
  readonly hasAttestation?: boolean | undefined;
}

export interface FrameInput<TEntity extends EntityRecord = EntityRecord> {
  readonly scope: string;
  readonly prev: FramePrevInput | null;
  readonly curr: FrameCurrInput<TEntity>;
  readonly view: ViewOptions<TEntity>;
  readonly forceSnapshot?: boolean | undefined;
  readonly hasAttestation?: boolean | undefined;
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
  readonly priority?: EntityPriority<TEntity> | undefined;
  readonly fieldsRegistry?: FieldsLookup | undefined;
  readonly alreadyProjected?: boolean | undefined;
}

export interface FrameResult extends FramePayload {
  readonly kind: FrameKind;
  readonly envelope: FrameJsonEnvelope;
  readonly sliceEntities: readonly JsonObject[];
  readonly renderEntities: readonly JsonObject[];
  readonly fieldsEntry?: readonly [string, readonly string[]] | undefined;
}

export interface CodecOptions {
  readonly crypto: CryptoProvider;
  readonly hasher?: Blake3Hasher | undefined;
  readonly protocolVer?: ProtocolVersion | undefined;
  readonly maxHop?: number | undefined;
  readonly maxDeltaFraction?: number | undefined;
  readonly fieldsRegistry?: FieldsLookup | undefined;
}

export interface CodecInstance<TEntity extends EntityRecord = EntityRecord> {
  readonly schemaHash: string;
  readonly policy: CompiledEntityPolicy<TEntity>;
  readonly hashState: (protocolVer: ProtocolVersion, entities: readonly TEntity[]) => string;
  readonly canTryUnchanged: (input: Pick<TryUnchangedInput<TEntity>, "scope" | "since" | "view" | "hasAttestation">) => boolean;
  readonly tryFrameUnchanged: (input: TryUnchangedInput<TEntity>) => FrameResult | null;
  readonly frame: (input: FrameInput<TEntity>) => FrameResult;
  readonly framePlan: (input: FramePlanInput<TEntity>) => FrameResult;
  readonly slice: (input: SliceInput<TEntity>) => readonly JsonObject[];
  readonly checkWindow: (input: SliceInput<TEntity> & { readonly targetKey: string }) => "in" | "hidden" | "missing_bound";
}

export interface FrameSharedDeps {
  readonly computeEntityDiffs: (
    prev: readonly JsonObject[],
    curr: readonly JsonObject[],
    keyField: string,
    keyedMaps?: Readonly<Record<string, string>>,
  ) => readonly DiffOp[];
  readonly collapseTombstones: (ops: readonly DiffOp[], survivingKeys: readonly string[]) => readonly DiffOp[];
  readonly buildFrameJson: (envelope: FrameJsonEnvelope) => string;
  readonly formatDiffOpLine: (op: DiffOp, keyField: string) => string;
  readonly sliceAfterKey: (
    sorted: readonly OrderedItem<EntityRecord>[],
    afterKey: string | undefined,
  ) => readonly OrderedItem<EntityRecord>[];
  readonly sliceToCutKey: (
    afterSliced: readonly OrderedItem<EntityRecord>[],
    cutKey: string | undefined,
  ) => readonly OrderedItem<EntityRecord>[];
}
