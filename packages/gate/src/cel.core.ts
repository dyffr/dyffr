import { type JsonObject, UnimplementedError } from "@dyffr/codec";
import type { CelAstNode } from "./gate.types";

export function parseCelSubset(_expr: string): CelAstNode {
  throw new UnimplementedError("parseCelSubset");
}

export function evaluateCelSubset(_ast: CelAstNode, _context: JsonObject, _maxFuel?: number): boolean {
  throw new UnimplementedError("evaluateCelSubset");
}
