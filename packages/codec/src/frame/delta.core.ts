import {
  type DiffOp,
  type EntityRecord,
  type FrameBoundary,
  type FrameJsonEnvelope,
  type ViewSig,
  matchesDigestPrefix,
} from "@dyffr/contracts";
import { decodeFieldsTag, percentEncodeTokenPart } from "@dyffr/viewsig";
import { fitBudgetWindow } from "./delta.budget.types";
import { buildWindowDeltaOps, normalizeViewFieldsOf } from "./delta.ops.types";
import { buildTokenStringCore } from "./delta.token.types";
import type { DeltaDeps } from "./delta.types";
import type { FrameInput, FramePrevInput, FrameResult } from "./framer.types";
import type { OrderedItem } from "./slicer.types";

export function emitSnapshotResultCore<TEntity extends EntityRecord>(
  deps: DeltaDeps<TEntity>,
  input: FrameInput<TEntity>,
  currOrdered: readonly OrderedItem<EntityRecord>[],
  fieldsTag: string | undefined,
  fieldsEntry: readonly [string, readonly string[]] | undefined,
): FrameResult {
  const repair = input.view.repairPrefix;
  const afterSliced =
    repair !== undefined ? currOrdered.filter((item) => item.key.startsWith(repair)) : deps.sliceAfterKey(currOrdered, input.view.after);
  const target = repair === undefined && input.view.cutKey !== undefined ? deps.sliceToCutKey(afterSliced, input.view.cutKey) : afterSliced;
  const upstreamFlag = input.curr.upstreamTruncated ?? false;
  const windowTruncated = upstreamFlag || target.length < afterSliced.length;
  const total = repair !== undefined ? target.length : input.curr.entities.length;
  const buildText = (
    shown: readonly OrderedItem<EntityRecord>[],
    cutKey: string | undefined,
    minimumBig: boolean,
    includeBoundary = true,
  ): string => {
    const hasSig = repair === undefined && (fieldsTag !== undefined || input.view.after !== undefined || cutKey !== undefined);
    const sig: ViewSig | null = hasSig ? { fieldsTag, afterKey: input.view.after, cutKey, hop: 0 } : null;
    const tok = buildTokenStringCore(input.scope, input.curr.state, input.curr.cas, sig);
    const lines = [
      ...deps.formatSnapshotLines(
        `@${tok}`,
        shown.map((s) => s.selected),
        deps.policy.keyField,
        minimumBig,
      ),
    ];
    if (includeBoundary && cutKey !== undefined && (shown.length < target.length || windowTruncated)) {
      lines.push(deps.formatBoundaryLine({ shown: shown.length, total, has_more: true, after: cutKey }, upstreamFlag));
    }
    return lines.join("\n");
  };
  const estimateText = (shown: readonly OrderedItem<EntityRecord>[], cutKey: string | undefined, minimumBig: boolean): string =>
    buildText(shown, cutKey, minimumBig, false);
  const win = fitBudgetWindow(deps, target, windowTruncated, repair !== undefined ? undefined : input.view.budget, estimateText);
  const hasFinalSig = repair === undefined && (fieldsTag !== undefined || input.view.after !== undefined || win.cutKey !== undefined);
  const finalSig: ViewSig | null = hasFinalSig ? { fieldsTag, afterKey: input.view.after, cutKey: win.cutKey, hop: 0 } : null;
  const token = buildTokenStringCore(input.scope, input.curr.state, input.curr.cas, finalSig);
  const boundary: FrameBoundary | undefined =
    win.truncated && win.cutKey !== undefined ? { shown: win.shown.length, total, has_more: true, after: win.cutKey } : undefined;
  const sliceEntities = win.shown.map((s) => s.selected);
  const jsonEntities = win.shown.map((s) => deps.selectFieldsOnEntity(deps.policy.keyField, s.render, input.view.fields));
  const envelope: FrameJsonEnvelope = { token, kind: "snapshot", entities: jsonEntities, boundary };
  return {
    kind: "snapshot",
    token,
    text: buildText(win.shown, win.cutKey, win.minimumBig),
    json: deps.buildFrameJson(envelope),
    envelope,
    sliceEntities,
    renderEntities: win.shown.map((s) => s.render),
    fieldsEntry,
  };
}

export function buildUnchangedFrameCore<TEntity extends EntityRecord>(
  deps: DeltaDeps<TEntity>,
  state: string,
  prevCas: string,
  currCas: string,
  viewSig: ViewSig | null,
  currShown: readonly OrderedItem<EntityRecord>[],
  fieldsEntry?: readonly [string, readonly string[]],
): FrameResult {
  const tok = buildTokenStringCore(null, state, currCas, viewSig);
  const unchangedText = prevCas === currCas ? "=" : `=:${percentEncodeTokenPart(currCas)}`;
  const envelope: FrameJsonEnvelope = { token: tok, kind: "unchanged" };
  return {
    kind: "unchanged",
    token: tok,
    text: unchangedText,
    json: deps.buildFrameJson(envelope),
    envelope,
    sliceEntities: currShown.map((c) => c.selected),
    renderEntities: currShown.map((c) => c.render),
    fieldsEntry,
  };
}

function bindCurrShown<TEntity extends EntityRecord>(
  deps: DeltaDeps<TEntity>,
  input: FrameInput<TEntity>,
  currOrdered: readonly OrderedItem<EntityRecord>[],
  shownCount: number,
): readonly OrderedItem<EntityRecord>[] {
  const currAfter = deps.sliceAfterKey(currOrdered, input.view.after);
  const currBounded =
    input.view.cutKey !== undefined && input.view.budget === undefined ? deps.sliceToCutKey(currAfter, input.view.cutKey) : currAfter;
  return currBounded.slice(0, shownCount);
}

function isUnchangedFrame<TEntity extends EntityRecord>(
  deps: DeltaDeps<TEntity>,
  prev: FramePrevInput,
  state: string,
  fieldsTag: string | undefined,
  after: string | undefined,
  boundaryAfter: string | undefined,
  prevShown: readonly OrderedItem<EntityRecord>[],
  currShown: readonly OrderedItem<EntityRecord>[],
): boolean {
  return (
    matchesDigestPrefix(prev.state, state) &&
    prev.viewSig?.fieldsTag === fieldsTag &&
    prev.viewSig?.afterKey === after &&
    prev.viewSig?.cutKey === boundaryAfter &&
    deps.slicesEqual(
      prevShown.map((p) => p.selected),
      currShown.map((c) => c.selected),
    )
  );
}

function isSnapshotFallback(
  hasAttestation: boolean | undefined,
  prevOrderedCount: number,
  touchedCount: number,
  maxDeltaFraction: number | undefined,
  fieldsTag: string | undefined,
  hopChained: boolean,
): boolean {
  return (
    !hasAttestation &&
    prevOrderedCount > 0 &&
    touchedCount > 0 &&
    touchedCount < prevOrderedCount &&
    touchedCount / prevOrderedCount >= (maxDeltaFraction ?? 0.3) &&
    (fieldsTag === undefined || hopChained)
  );
}

function stripHeaderLine(text: string): string {
  const nl = text.indexOf("\n");
  return nl === -1 ? "" : text.slice(nl + 1);
}

function estimateDeltaBodyTokens<TEntity extends EntityRecord>(deps: DeltaDeps<TEntity>, body: string): number {
  return body
    .split("\n")
    .filter((line) => !line.startsWith("... "))
    .reduce((sum, line) => sum + deps.estimateTokens(line), 0);
}

function fullSnapshotBodyTokens<TEntity extends EntityRecord>(
  deps: DeltaDeps<TEntity>,
  currOrdered: readonly OrderedItem<EntityRecord>[],
): number {
  const body = deps
    .formatSnapshotLines(
      "@",
      currOrdered.map((item) => item.sync),
      deps.policy.keyField,
      false,
    )
    .slice(1)
    .join("\n");
  return deps.estimateTokens(body);
}

function renderDeltaText<TEntity extends EntityRecord>(
  deps: DeltaDeps<TEntity>,
  input: FrameInput<TEntity>,
  ops: readonly DiffOp[],
  boundary: FrameBoundary | undefined,
  deltaSig: ViewSig,
): { readonly token: string; readonly text: string } {
  const token = buildTokenStringCore(null, input.curr.state, input.curr.cas, deltaSig);
  const lines = [`@${token}`, ...ops.map((op) => deps.formatDiffOpLine(op, deps.policy.keyField))];
  if (boundary !== undefined) lines.push(deps.formatBoundaryLine(boundary, input.curr.upstreamTruncated ?? false));
  return { token, text: lines.join("\n") };
}

export function emitDeltaFrameCore<TEntity extends EntityRecord>(
  deps: DeltaDeps<TEntity>,
  input: FrameInput<TEntity>,
  prevOrdered: readonly OrderedItem<EntityRecord>[],
  currOrdered: readonly OrderedItem<EntityRecord>[],
  fieldsTag: string | undefined,
  fieldsEntry: readonly [string, readonly string[]] | undefined,
): FrameResult {
  const prev = input.prev;
  const snapResult = emitSnapshotResultCore(deps, input, currOrdered, fieldsTag, fieldsEntry);
  if (prev === null) return snapResult;
  const prevSig = prev.viewSig;
  const prevShown = deps.sliceToCutKey(deps.sliceAfterKey(prevOrdered, prevSig?.afterKey), prevSig?.cutKey);
  const currShown = bindCurrShown(deps, input, currOrdered, snapResult.sliceEntities.length);
  if (
    isUnchangedFrame(deps, prev, input.curr.state, fieldsTag, input.view.after, snapResult.envelope.boundary?.after, prevShown, currShown)
  ) {
    return buildUnchangedFrameCore(deps, input.curr.state, prev.cas, input.curr.cas, prevSig, currShown, fieldsEntry);
  }
  const windowed = prevSig?.cutKey !== undefined || prevSig?.afterKey !== undefined || snapResult.envelope.boundary !== undefined;
  const { ops, touchedCount } = buildWindowDeltaOps(deps, prevOrdered, currOrdered, prevShown, currShown, input.view.fields, windowed);
  const hopChained = (prevSig?.hop ?? 0) >= 1;
  if (isSnapshotFallback(input.hasAttestation, prevOrdered.length, touchedCount, deps.options.maxDeltaFraction, fieldsTag, hopChained)) {
    return snapResult;
  }
  const deltaSig: ViewSig = {
    fieldsTag,
    afterKey: input.view.after,
    cutKey: snapResult.envelope.boundary?.after,
    hop: (prevSig?.hop ?? 0) + 1,
  };
  const rendered = renderDeltaText(deps, input, ops, snapResult.envelope.boundary, deltaSig);
  const snapshotTokens = Math.max(
    estimateDeltaBodyTokens(deps, stripHeaderLine(snapResult.text)),
    fullSnapshotBodyTokens(deps, currOrdered),
  );
  const isReslice = prevSig?.fieldsTag !== fieldsTag;
  if (!isReslice && estimateDeltaBodyTokens(deps, stripHeaderLine(rendered.text)) >= 0.8 * snapshotTokens) return snapResult;
  const envelope: FrameJsonEnvelope = { token: rendered.token, kind: "delta", ops, boundary: snapResult.envelope.boundary };
  return {
    kind: "delta",
    token: rendered.token,
    text: rendered.text,
    json: deps.buildFrameJson(envelope),
    envelope,
    sliceEntities: snapResult.sliceEntities,
    renderEntities: snapResult.renderEntities,
    fieldsEntry,
  };
}

export function resolvePrevFieldsTagCore<TEntity extends EntityRecord>(
  deps: DeltaDeps<TEntity>,
  input: FrameInput<TEntity>,
): readonly string[] | undefined | null {
  const prev = input.prev;
  if (prev === null || input.forceSnapshot || input.view.repairPrefix !== undefined) return null;
  if (!input.hasAttestation && (prev.viewSig?.hop ?? 0) >= (deps.options.maxHop ?? 5)) return null;
  if (prev.viewSig?.fieldsTag === undefined) return normalizeViewFieldsOf(input.view.fields);
  return decodeFieldsTag(
    deps.policy.knownPaths,
    prev.viewSig.fieldsTag,
    input.view.fieldsRegistry ?? prev.fieldsRegistry ?? deps.options.fieldsRegistry,
  );
}
