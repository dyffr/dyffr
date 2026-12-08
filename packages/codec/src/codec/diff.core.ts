import { UnimplementedError } from "../errors.types";
import type { JsonObject } from "../schema/crypto.types";
import type { DiffOp } from "./diff.types";

export function computeEntityDiffs(
  _prevEntities: readonly JsonObject[],
  _currEntities: readonly JsonObject[],
  _keyField: string,
  _keyedMaps?: Readonly<Record<string, string>>,
): readonly DiffOp[] {
  throw new UnimplementedError("computeEntityDiffs");
}

export function collapseTombstones(_ops: readonly DiffOp[], _survivingKeys: readonly string[]): readonly DiffOp[] {
  throw new UnimplementedError("collapseTombstones");
}
