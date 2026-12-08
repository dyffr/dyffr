import type { CodecInstance } from "@dyffr/codec";
import { type BaselineCache, type TransportInvocationInput, type TransportInvocationResult, UnimplementedError } from "@dyffr/contracts";
import type { SqliteTask } from "./sqlite.types";

export function sqliteHmac(_value: string): string {
  throw new UnimplementedError("stateful-sqlite.hmac");
}

export function sqliteInvoke(
  codec: CodecInstance<SqliteTask>,
  _ring: BaselineCache<SqliteTask>,
  _input: TransportInvocationInput,
): Promise<TransportInvocationResult> {
  throw new UnimplementedError(`stateful-sqlite.invoke(${codec.policy.name})`);
}
