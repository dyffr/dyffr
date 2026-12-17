import { type DiffOp, type EntityRecord, jsonValuesEqual, normalizeDotPath } from "@dyffr/contracts";
import type { DeltaDeps } from "./delta.types";
import type { OrderedItem } from "./slicer.types";

export function normalizeViewFieldsOf(fields: readonly string[] | undefined): readonly string[] | undefined {
  return fields !== undefined && fields.length > 0 ? fields : undefined;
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

export function buildWindowDeltaOps<TEntity extends EntityRecord>(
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
