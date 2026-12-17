import {
  type DiffOp,
  type EntityRecord,
  type FrameBoundary,
  type FrameJsonEnvelope,
  type ViewSig,
  WIRE_PREFIX_CHARS,
  jsonValuesEqual,
  matchesDigestPrefix,
  normalizeDotPath,
} from "@dyffr/contracts";
import { decodeFieldsTag, formatToken, percentEncodeTokenPart } from "@dyffr/viewsig";
import type { DeltaDeps } from "./delta.types";
import type { FrameInput, FrameResult } from "./framer.types";
import type { OrderedItem } from "./slicer.types";

interface BudgetWindowResult {
  readonly shown: readonly OrderedItem<EntityRecord>[];
  readonly cutKey: string | undefined;
  readonly minimumBig: boolean;
  readonly truncated: boolean;
}

function buildTokenStringCore(scope: string | null, state: string, cas: string, viewSig: ViewSig | null): string {
  return formatToken({
    scope: scope !== null ? scope.slice(0, WIRE_PREFIX_CHARS) : null,
    state: state.slice(0, WIRE_PREFIX_CHARS),
    cas,
    viewSig,
  });
}

function fitBudgetWindow<TEntity extends EntityRecord>(
  deps: DeltaDeps<TEntity>,
  afterSliced: readonly OrderedItem<EntityRecord>[],
  upstreamTruncated: boolean,
  budget: number | undefined,
  buildTextFor: (shown: readonly OrderedItem<EntityRecord>[], cutKey: string | undefined, minimumBig: boolean) => string,
): BudgetWindowResult {
  if (budget === undefined || afterSliced.length === 0) {
    const hasMore = upstreamTruncated;
    return {
      shown: afterSliced,
      cutKey: hasMore ? afterSliced[afterSliced.length - 1]?.key : undefined,
      minimumBig: false,
      truncated: hasMore,
    };
  }
  let accepted = 0;
  for (let i = 0; i < afterSliced.length; i++) {
    const candidate = afterSliced.slice(0, i + 1);
    const lastKey = candidate[candidate.length - 1]?.key;
    const hasMore = candidate.length < afterSliced.length || upstreamTruncated;
    if (estimateFrameTokens(deps, buildTextFor(candidate, hasMore ? lastKey : undefined, false)) <= budget) {
      accepted = i + 1;
      continue;
    }
    if (i === 0) return { shown: candidate, cutKey: lastKey, minimumBig: true, truncated: true };
    break;
  }
  const shown = afterSliced.slice(0, accepted);
  const hasMore = shown.length < afterSliced.length || upstreamTruncated;
  return { shown, cutKey: hasMore ? shown[shown.length - 1]?.key : undefined, minimumBig: false, truncated: hasMore };
}

function estimateFrameTokens<TEntity extends EntityRecord>(deps: DeltaDeps<TEntity>, text: string): number {
  let total = 0;
  for (const line of text.split("\n")) {
    let tokens = deps.estimateTokens(line);
    if (line.startsWith("+ ") || line.startsWith("!big ")) tokens += 3;
    total += tokens;
  }
  return total;
}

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

function isDeleteHiddenByView<TEntity extends EntityRecord>(
  deps: DeltaDeps<TEntity>,
  pointer: string,
  viewFields: readonly string[] | undefined,
): boolean {
  const dotPath = deps.decodePointerToDotPath(pointer);
  if (viewFields !== undefined) {
    const normFields = viewFields.map((f) => normalizeDotPath(f));
    return !normFields.some((f) => f === dotPath || dotPath.startsWith(`${f}.`) || f.startsWith(`${dotPath}.`));
  }
  return deps.classifyPath(deps.policy, dotPath) === "volatile";
}

function buildWindowDeltaOps<TEntity extends EntityRecord>(
  deps: DeltaDeps<TEntity>,
  prevOrdered: readonly OrderedItem<EntityRecord>[],
  currOrdered: readonly OrderedItem<EntityRecord>[],
  prevShown: readonly OrderedItem<EntityRecord>[],
  currShown: readonly OrderedItem<EntityRecord>[],
  viewFields: readonly string[] | undefined,
  windowed: boolean,
): { readonly ops: readonly DiffOp[]; readonly touchedCount: number } {
  const prevAllKeys = new Set(prevOrdered.map((p) => p.key));
  const currAllKeys = new Set(currOrdered.map((c) => c.key));
  const prevShownMap = new Map(prevShown.map((item) => [item.key, item]));
  const currShownMap = new Map(currShown.map((item) => [item.key, item]));
  const currOrderedMap = new Map(currOrdered.map((item) => [item.key, item]));
  const ops: DiffOp[] = [];
  let touched = 0;
  let hidden = 0;
  for (const item of currShown) {
    const prevItem = prevShownMap.get(item.key);
    if (prevItem !== undefined) {
      const rawOps = deps.computeEntityDiffs([prevItem.selected], [item.selected], deps.policy.keyField, deps.policy.keyedMaps);
      const entityOps = rawOps.filter((op) => op.kind !== "delete" || !isDeleteHiddenByView(deps, op.pointer, viewFields));
      if (entityOps.length > 0) touched++;
      ops.push(...entityOps);
    } else if (prevAllKeys.has(item.key)) {
      ops.push({ kind: "reveal", key: item.key, attrs: item.selected });
    } else if (windowed) {
      touched++;
      ops.push({ kind: "reveal", key: item.key, attrs: item.selected });
    } else {
      touched++;
      ops.push({ kind: "add", key: item.key, attrs: item.selected });
    }
  }
  for (const prevItem of prevShown) {
    if (currShownMap.has(prevItem.key)) continue;
    const currItem = currOrderedMap.get(prevItem.key);
    if (currItem === undefined) {
      touched++;
      ops.push({ kind: "remove", key: prevItem.key });
    } else if (jsonValuesEqual(prevItem.sync, currItem.sync)) {
      hidden++;
    }
  }
  if (hidden > 0) ops.push({ kind: "hide", count: hidden });
  const collapsed = deps.collapseTombstones(ops, [...currAllKeys]);
  const rawRemovals = ops.filter((op) => op.kind === "remove").length;
  const remainingRemovals = collapsed.filter((op) => op.kind === "remove").length;
  const collapseOps = collapsed.filter((op) => op.kind === "collapse").length;
  const effectiveTouched = touched - (rawRemovals - remainingRemovals) + collapseOps;
  return { ops: collapsed, touchedCount: effectiveTouched };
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
  const prevShown = deps.sliceToCutKey(deps.sliceAfterKey(prevOrdered, prev.viewSig?.afterKey), prev.viewSig?.cutKey);
  const currAfter = deps.sliceAfterKey(currOrdered, input.view.after);
  const currBounded =
    input.view.cutKey !== undefined && input.view.budget === undefined ? deps.sliceToCutKey(currAfter, input.view.cutKey) : currAfter;
  const currShown = currBounded.slice(0, snapResult.sliceEntities.length);
  if (
    matchesDigestPrefix(prev.state, input.curr.state) &&
    prev.viewSig?.fieldsTag === fieldsTag &&
    prev.viewSig?.afterKey === input.view.after &&
    prev.viewSig?.cutKey === snapResult.envelope.boundary?.after &&
    deps.slicesEqual(
      prevShown.map((p) => p.selected),
      currShown.map((c) => c.selected),
    )
  ) {
    return buildUnchangedFrameCore(deps, input.curr.state, prev.cas, input.curr.cas, prev.viewSig, currShown, fieldsEntry);
  }
  const windowed = prev.viewSig?.cutKey !== undefined || prev.viewSig?.afterKey !== undefined || snapResult.envelope.boundary !== undefined;
  const { ops, touchedCount } = buildWindowDeltaOps(deps, prevOrdered, currOrdered, prevShown, currShown, input.view.fields, windowed);
  const hopChained = (prev.viewSig?.hop ?? 0) >= 1;
  if (
    !input.hasAttestation &&
    prevOrdered.length > 0 &&
    touchedCount > 0 &&
    touchedCount < prevOrdered.length &&
    touchedCount / prevOrdered.length >= (deps.options.maxDeltaFraction ?? 0.3) &&
    (fieldsTag === undefined || hopChained)
  ) {
    return snapResult;
  }
  const deltaSig: ViewSig = {
    fieldsTag,
    afterKey: input.view.after,
    cutKey: snapResult.envelope.boundary?.after,
    hop: (prev.viewSig?.hop ?? 0) + 1,
  };
  const token = buildTokenStringCore(null, input.curr.state, input.curr.cas, deltaSig);
  const lines = [`@${token}`, ...ops.map((op) => deps.formatDiffOpLine(op, deps.policy.keyField))];
  if (snapResult.envelope.boundary !== undefined) {
    lines.push(deps.formatBoundaryLine(snapResult.envelope.boundary, input.curr.upstreamTruncated ?? false));
  }
  const deltaText = lines.join("\n");
  const bodyOf = (text: string): string => {
    const nl = text.indexOf("\n");
    return nl === -1 ? "" : text.slice(nl + 1);
  };
  const estimateBodyTokens = (dep: DeltaDeps<TEntity>, body: string): number =>
    body
      .split("\n")
      .filter((line) => !line.startsWith("... "))
      .reduce((sum, line) => sum + dep.estimateTokens(line), 0);
  const fullSnapshotBody = deps
    .formatSnapshotLines(
      "@",
      currOrdered.map((item) => item.sync),
      deps.policy.keyField,
      false,
    )
    .slice(1)
    .join("\n");
  const snapshotTokens = Math.max(estimateBodyTokens(deps, bodyOf(snapResult.text)), deps.estimateTokens(fullSnapshotBody));
  const isReslice = prev.viewSig?.fieldsTag !== fieldsTag;
  if (!isReslice && estimateBodyTokens(deps, bodyOf(deltaText)) >= 0.8 * snapshotTokens) return snapResult;
  const envelope: FrameJsonEnvelope = { token, kind: "delta", ops, boundary: snapResult.envelope.boundary };
  return {
    kind: "delta",
    token,
    text: deltaText,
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

function normalizeViewFieldsOf(fields: readonly string[] | undefined): readonly string[] | undefined {
  return fields !== undefined && fields.length > 0 ? fields : undefined;
}
