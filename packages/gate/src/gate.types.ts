import {
  type CompiledEntityPolicy,
  type CryptoProvider,
  DyffrDomainError,
  type EntityRecord,
  type EntitySnapshot,
  type TransportProgressEvent,
} from "@dyffr/contracts";
import type { FileLockHandle } from "@dyffr/store";

export type GateErrorCode = "INVALID_CEL" | "FUEL_EXHAUSTED" | "WAITER_LIMIT_EXCEEDED" | "GATE_TIMEOUT";

export class GateError extends DyffrDomainError {
  public override readonly code: GateErrorCode;

  public constructor(code: GateErrorCode, message: string, retryable = false, retryAfterMs?: number) {
    super("GateError", code, message, { retryable, details: { retryAfterMs } });
    this.code = code;
  }
}

export interface GateConfig {
  readonly minBackoffMs?: number | undefined;
  readonly maxBackoffMs?: number | undefined;
  readonly maxConcurrentWaiters?: number | undefined;
  readonly maxFuel?: number | undefined;
  readonly lockDir?: string | undefined;
}

export type CelLiteral = string | number | boolean | null;

export type CelAstNode =
  | { readonly kind: "literal"; readonly value: CelLiteral }
  | { readonly kind: "ident"; readonly name: string }
  | { readonly kind: "member"; readonly target: CelAstNode; readonly property: string }
  | { readonly kind: "unary"; readonly op: "!" | "-"; readonly operand: CelAstNode }
  | {
      readonly kind: "binary";
      readonly op: "==" | "!=" | "<" | "<=" | ">" | ">=" | "&&" | "||";
      readonly left: CelAstNode;
      readonly right: CelAstNode;
    }
  | { readonly kind: "call"; readonly fn: "size" | "has"; readonly args: readonly CelAstNode[] }
  | {
      readonly kind: "comprehension";
      readonly op: "exists" | "all";
      readonly target: CelAstNode;
      readonly iterVar: string;
      readonly predicate: CelAstNode;
    };

export interface GateWaitInput<TEntity extends EntityRecord = EntityRecord> {
  readonly scope: string;
  readonly expr: string;
  readonly timeoutMs: number;
  readonly policy: CompiledEntityPolicy<TEntity>;
  readonly crypto: CryptoProvider;
  readonly poll: () => Promise<EntitySnapshot<TEntity>>;
  readonly onProgress?: ((event: TransportProgressEvent) => void) | undefined;
  readonly waiterLock?: FileLockHandle | undefined;
}

export interface GatePollResult<TEntity extends EntityRecord = EntityRecord> extends EntitySnapshot<TEntity> {
  readonly satisfied: boolean;
  readonly polls: number;
}
