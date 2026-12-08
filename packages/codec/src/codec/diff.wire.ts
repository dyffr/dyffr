import type { DiffOp, JsonObject } from "@dyffr/contracts";
import { collapseTombstonesCore, computeEntityDiffsCore } from "./diff.core";

export function computeEntityDiffs(
  prevEntities: readonly JsonObject[],
  currEntities: readonly JsonObject[],
  keyField: string,
  keyedMaps?: Readonly<Record<string, string>>,
): readonly DiffOp[] {
  return computeEntityDiffsCore(prevEntities, currEntities, keyField, keyedMaps);
}

export function collapseTombstones(ops: readonly DiffOp[], survivingKeys: readonly string[]): readonly DiffOp[] {
  return collapseTombstonesCore(ops, survivingKeys);
}
