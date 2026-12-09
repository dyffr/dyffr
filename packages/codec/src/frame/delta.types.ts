import type { CompiledEntityPolicy, EntityRecord, FrameBoundary, JsonObject } from "@dyffr/contracts";
import type { CodecOptions, FrameSharedDeps } from "./framer.types";

export interface DeltaDeps<TEntity extends EntityRecord> extends FrameSharedDeps {
  readonly policy: CompiledEntityPolicy<TEntity>;
  readonly options: CodecOptions;
  readonly estimateTokens: (text: string) => number;
  readonly formatBoundaryLine: (boundary: FrameBoundary, upstreamTruncated: boolean) => string;
  readonly formatSnapshotLines: (
    header: string,
    entities: readonly JsonObject[],
    keyField: string,
    minimumBig: boolean,
  ) => readonly string[];
  readonly slicesEqual: (a: readonly JsonObject[], b: readonly JsonObject[]) => boolean;
}
