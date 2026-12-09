import { type EntityRecord, UnimplementedError } from "@dyffr/contracts";
import type { GateConfig, GatePollResult, GateWaitInput } from "./gate.types";

export function waitForGateCore<TEntity extends EntityRecord>(
  _input: GateWaitInput<TEntity>,
  _config?: GateConfig,
): Promise<GatePollResult<TEntity>> {
  throw new UnimplementedError("waitForGate");
}
