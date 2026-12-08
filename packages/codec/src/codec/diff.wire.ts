import type { JsonObject } from "../schema/crypto.types";
import { collapseTombstonesCore, computeEntityDiffsCore } from "./diff.core";
import type { DiffOp } from "./diff.types";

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
