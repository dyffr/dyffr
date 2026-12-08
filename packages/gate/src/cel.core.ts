import { type JsonObject, UnimplementedError } from "@dyffr/contracts";
import type { CelAstNode } from "./gate.types";

export function parseCelSubsetCore(_expr: string): CelAstNode {
  throw new UnimplementedError("parseCelSubset");
}

export function evaluateCelSubsetCore(_ast: CelAstNode, _context: JsonObject, _maxFuel?: number): boolean {
  throw new UnimplementedError("evaluateCelSubset");
}
