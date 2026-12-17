import type { CompiledEntityPolicy, EntityPriority, EntityRecord, JsonObject, PriorityRankRule, ViewSig } from "@dyffr/contracts";
import {
  checkWindowMembershipCore,
  decodePointerToDotPathCore,
  extractEntityKeyCore,
  resolvePriorityCore,
  selectFieldsOnEntityCore,
  sliceAfterKeyCore,
  sliceToCutKeyCore,
  slicesEqualCore,
  sortOrderedItemsCore,
} from "./slicer.core";
import type { OrderedItem } from "./slicer.types";

export function selectFieldsOnEntity(keyField: string, baseObj: JsonObject, fields: readonly string[] | undefined): JsonObject {
  return selectFieldsOnEntityCore(keyField, baseObj, fields);
}

export function resolvePriority<TEntity extends EntityRecord>(
  raw: TEntity,
  syncObj: JsonObject,
  key: string,
  priority: EntityPriority<TEntity> | undefined,
  rules: readonly PriorityRankRule[],
): number {
  return resolvePriorityCore(raw, syncObj, key, priority, rules);
}

export function sortOrderedItems<TEntity extends EntityRecord>(items: readonly OrderedItem<TEntity>[]): readonly OrderedItem<TEntity>[] {
  return sortOrderedItemsCore(items);
}

export function sliceAfterKey<TEntity extends EntityRecord>(
  sorted: readonly OrderedItem<TEntity>[],
  afterKey: string | undefined,
): readonly OrderedItem<TEntity>[] {
  return sliceAfterKeyCore(sorted, afterKey);
}

export function sliceToCutKey<TEntity extends EntityRecord>(
  afterSliced: readonly OrderedItem<TEntity>[],
  cutKey: string | undefined,
): readonly OrderedItem<TEntity>[] {
  return sliceToCutKeyCore(afterSliced, cutKey);
}

export function extractEntityKey<TEntity extends EntityRecord>(policy: CompiledEntityPolicy<TEntity>, entity: TEntity): string {
  return extractEntityKeyCore(policy, entity);
}

export function checkWindowMembership<TEntity extends EntityRecord>(
  sorted: readonly OrderedItem<TEntity>[],
  viewSig: ViewSig | null,
  targetKey: string,
): "in" | "hidden" | "missing_bound" {
  return checkWindowMembershipCore(sorted, viewSig, targetKey);
}

export function decodePointerToDotPath(pointer: string): string {
  return decodePointerToDotPathCore(pointer);
}

export function slicesEqual(a: readonly JsonObject[], b: readonly JsonObject[]): boolean {
  return slicesEqualCore(a, b);
}
