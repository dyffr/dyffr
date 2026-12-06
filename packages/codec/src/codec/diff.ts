import { UnimplementedError } from "../errors";
import type { JsonObject, JsonValue } from "../schema/crypto";

export type DiffOp =
  | { readonly kind: "add"; readonly key: string; readonly attrs: JsonObject }
  | { readonly kind: "remove"; readonly key: string }
  | { readonly kind: "collapse"; readonly prefix: string; readonly count: number }
  | { readonly kind: "replace"; readonly key: string; readonly pointer: string; readonly prev: JsonValue; readonly next: JsonValue }
  | { readonly kind: "insert"; readonly key: string; readonly pointer: string; readonly value: JsonValue }
  | { readonly kind: "delete"; readonly key: string; readonly pointer: string }
  | { readonly kind: "reveal"; readonly key: string; readonly attrs: JsonObject }
  | { readonly kind: "hide"; readonly count: number };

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
