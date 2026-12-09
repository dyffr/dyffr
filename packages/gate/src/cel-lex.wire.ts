import { tokenizeCelCore } from "./cel-lex.core";
import type { CelToken } from "./cel-lex.types";

export function tokenizeCel(expr: string): readonly CelToken[] {
  return tokenizeCelCore(expr);
}
