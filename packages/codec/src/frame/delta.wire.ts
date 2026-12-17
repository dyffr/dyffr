import type { EntityRecord } from "@dyffr/contracts";
import { buildUnchangedFrameCore, emitDeltaFrameCore, emitSnapshotResultCore, resolvePrevFieldsTagCore } from "./delta.core";
import type { DeltaDeps } from "./delta.types";
import type { FrameResult } from "./framer.types";

export type { DeltaDeps };

export function emitSnapshotResult<TEntity extends EntityRecord>(...args: Parameters<typeof emitSnapshotResultCore<TEntity>>): FrameResult {
  return emitSnapshotResultCore(...args);
}

export function buildUnchangedFrame<TEntity extends EntityRecord>(
  ...args: Parameters<typeof buildUnchangedFrameCore<TEntity>>
): FrameResult {
  return buildUnchangedFrameCore(...args);
}

export function emitDeltaFrame<TEntity extends EntityRecord>(...args: Parameters<typeof emitDeltaFrameCore<TEntity>>): FrameResult {
  return emitDeltaFrameCore(...args);
}

export function resolvePrevFieldsTag<TEntity extends EntityRecord>(
  ...args: Parameters<typeof resolvePrevFieldsTagCore<TEntity>>
): readonly string[] | undefined | null {
  return resolvePrevFieldsTagCore(...args);
}
