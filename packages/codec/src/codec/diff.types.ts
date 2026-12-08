import type { JsonObject, JsonValue } from "../schema/crypto.types";

export type DiffOp =
  | { readonly kind: "add"; readonly key: string; readonly attrs: JsonObject }
  | { readonly kind: "remove"; readonly key: string }
  | { readonly kind: "collapse"; readonly prefix: string; readonly count: number }
  | { readonly kind: "replace"; readonly key: string; readonly pointer: string; readonly prev: JsonValue; readonly next: JsonValue }
  | { readonly kind: "insert"; readonly key: string; readonly pointer: string; readonly value: JsonValue }
  | { readonly kind: "delete"; readonly key: string; readonly pointer: string }
  | { readonly kind: "reveal"; readonly key: string; readonly attrs: JsonObject }
  | { readonly kind: "hide"; readonly count: number };
