import { type DiffOp, type JsonObject, UnimplementedError } from "@dyffr/contracts";

export function computeEntityDiffsCore(
  _prevEntities: readonly JsonObject[],
  _currEntities: readonly JsonObject[],
  _keyField: string,
  _keyedMaps?: Readonly<Record<string, string>>,
): readonly DiffOp[] {
  throw new UnimplementedError("computeEntityDiffs");
}

export function collapseTombstonesCore(_ops: readonly DiffOp[], _survivingKeys: readonly string[]): readonly DiffOp[] {
  throw new UnimplementedError("collapseTombstones");
}
