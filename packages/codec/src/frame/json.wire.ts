import type { DiffOp, FrameBoundary, FrameJsonEnvelope, JsonObject, PrecondStatus } from "@dyffr/contracts";
import { percentEncodeTokenPart } from "@dyffr/viewsig";
import {
  buildFrameJsonCore,
  estimateTokensCore,
  formatBoundaryLineCore,
  formatDiffOpLineCore,
  formatPlanLineCore,
  formatSnapshotLinesCore,
} from "./json.core";

export function buildFrameJson(envelope: FrameJsonEnvelope): string {
  return buildFrameJsonCore(envelope);
}

export function estimateTokens(text: string): number {
  return estimateTokensCore(text);
}

export function formatDiffOpLine(op: DiffOp, keyField: string): string {
  return formatDiffOpLineCore(op, keyField);
}

export function formatBoundaryLine(boundary: FrameBoundary, upstreamTruncated: boolean): string {
  return formatBoundaryLineCore(boundary, upstreamTruncated, percentEncodeTokenPart);
}

export function formatSnapshotLines(
  header: string,
  entities: readonly JsonObject[],
  keyField: string,
  minimumBig: boolean,
): readonly string[] {
  return formatSnapshotLinesCore(header, entities, keyField, minimumBig);
}

export function formatPlanLine(precond: PrecondStatus, cas: string | null): string {
  return formatPlanLineCore(precond, cas, percentEncodeTokenPart);
}
