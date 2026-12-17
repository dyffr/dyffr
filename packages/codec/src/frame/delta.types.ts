import type { CompiledEntityPolicy, EntityRecord, FieldClass, FrameBoundary, JsonObject } from "@dyffr/contracts";
import type { CodecOptions, FrameSharedDeps } from "./framer.types";

export interface DeltaDeps<TEntity extends EntityRecord> extends FrameSharedDeps {
  readonly policy: CompiledEntityPolicy<TEntity>;
  readonly options: CodecOptions;
  readonly classifyPath: (policy: CompiledEntityPolicy<TEntity>, path: string) => FieldClass;
  readonly decodePointerToDotPath: (pointer: string) => string;
  readonly estimateTokens: (text: string) => number;
  readonly formatBoundaryLine: (boundary: FrameBoundary, upstreamTruncated: boolean) => string;
  readonly formatSnapshotLines: (
    header: string,
    entities: readonly JsonObject[],
    keyField: string,
    minimumBig: boolean,
  ) => readonly string[];
  readonly slicesEqual: (a: readonly JsonObject[], b: readonly JsonObject[]) => boolean;
  readonly selectFieldsOnEntity: (keyField: string, baseObj: JsonObject, fields: readonly string[] | undefined) => JsonObject;
}
