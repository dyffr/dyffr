import { UnimplementedError } from "@dyffr/codec";
import type { TransportInvocationInput, TransportInvocationResult } from "@dyffr/viewsig";

export function sqliteHmac(_value: string): string {
  throw new UnimplementedError("stateful-sqlite.hmac");
}

export function sqliteInvoke(
  policyName: string,
  maxEntriesPerScope: number,
  _input: TransportInvocationInput,
): Promise<TransportInvocationResult> {
  throw new UnimplementedError(`stateful-sqlite.invoke(${policyName}:${maxEntriesPerScope})`);
}
