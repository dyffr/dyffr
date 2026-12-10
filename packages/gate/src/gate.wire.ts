import { projectPred } from "@dyffr/codec";
import type { EntityRecord, JsonObject } from "@dyffr/contracts";
import { releaseFlock, tryAcquireFlock } from "@dyffr/store";
import { tokenizeCel } from "./cel-lex.wire";
import { evaluateCelSubsetCore, parseCelSubsetCore } from "./cel.core";
import type { CelAstNode, GateConfig, GatePollResult, GateWaitInput } from "./gate.types";
import { waitForGateCore } from "./waiter.core";

export function parseCelSubset(expr: string): CelAstNode {
  return parseCelSubsetCore(expr, tokenizeCel);
}

export function evaluateCelSubset(ast: CelAstNode, context: JsonObject, maxFuel?: number): boolean {
  return evaluateCelSubsetCore(ast, context, maxFuel);
}

export function waitForGate<TEntity extends EntityRecord>(
  input: GateWaitInput<TEntity>,
  config?: GateConfig,
): Promise<GatePollResult<TEntity>> {
  return waitForGateCore(input, config, {
    parseCel: parseCelSubset,
    evalCel: evaluateCelSubset,
    projectPred,
    tryLock: tryAcquireFlock,
    unlock: releaseFlock,
  });
}
