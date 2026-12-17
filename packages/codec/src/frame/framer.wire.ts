import type { CompiledEntityPolicy, EntityRecord } from "@dyffr/contracts";
import { createFieldsRegistry } from "@dyffr/viewsig";
import { collapseTombstones, computeEntityDiffs } from "../codec/diff.wire";
import { computeSchemaHash, computeStateDigest } from "../codec/hash.wire";
import { classifyPath, pathTouchesVolatile } from "../schema/policy.wire";
import { projectPred, projectRender, projectSync } from "../schema/projections.wire";
import { type DeltaDeps, buildUnchangedFrame, emitDeltaFrame, emitSnapshotResult, resolvePrevFieldsTag } from "./delta.wire";
import { createCodecCore } from "./framer.core";
import type { CodecInstance, CodecOptions } from "./framer.types";
import { buildFrameJson, estimateTokens, formatBoundaryLine, formatDiffOpLine, formatPlanLine, formatSnapshotLines } from "./json.wire";
import {
  checkWindowMembership,
  decodePointerToDotPath,
  extractEntityKey,
  resolvePriority,
  selectFieldsOnEntity,
  sliceAfterKey,
  sliceToCutKey,
  slicesEqual,
  sortOrderedItems,
} from "./slicer.wire";

export function createCodec<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  options: CodecOptions,
): CodecInstance<TEntity> {
  const fieldsRegistry = options.fieldsRegistry ?? createFieldsRegistry();
  const codecOptions: CodecOptions = { ...options, fieldsRegistry };
  const deltaDeps: DeltaDeps<TEntity> = {
    policy,
    options: codecOptions,
    classifyPath,
    decodePointerToDotPath,
    computeEntityDiffs,
    collapseTombstones,
    buildFrameJson,
    estimateTokens,
    formatDiffOpLine,
    formatBoundaryLine,
    formatSnapshotLines,
    sliceAfterKey,
    sliceToCutKey,
    slicesEqual,
    selectFieldsOnEntity,
  };
  return createCodecCore(policy, codecOptions, {
    computeSchemaHash: () => computeSchemaHash(policy, options.hasher),
    computeStateDigest: (ver, entities) => computeStateDigest(ver, entities, options.hasher),
    projectSync,
    projectPred,
    projectRender,
    classifyPath,
    pathTouchesVolatile,
    computeEntityDiffs,
    collapseTombstones,
    buildFrameJson,
    formatDiffOpLine,
    formatPlanLine,
    selectFieldsOnEntity,
    resolvePriority,
    sortOrderedItems,
    sliceAfterKey,
    sliceToCutKey,
    extractEntityKey,
    checkWindowMembership,
    emitSnapshot: (input, currOrdered, fieldsTag, fieldsEntry) => emitSnapshotResult(deltaDeps, input, currOrdered, fieldsTag, fieldsEntry),
    emitDelta: (input, prevOrdered, currOrdered, fieldsTag, fieldsEntry) =>
      emitDeltaFrame(deltaDeps, input, prevOrdered, currOrdered, fieldsTag, fieldsEntry),
    emitUnchanged: (state, prevCas, currCas, viewSig, currShown) =>
      buildUnchangedFrame(deltaDeps, state, prevCas, currCas, viewSig, currShown),
    resolvePrevFields: (input) => resolvePrevFieldsTag(deltaDeps, input),
  });
}
