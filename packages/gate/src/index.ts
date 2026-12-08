import {
  type CompiledEntityPolicy,
  type CryptoProvider,
  DyffrDomainError,
  type EntityRecord,
  type JsonObject,
  UnimplementedError,
} from "@dyffr/codec";
import type { FileLockHandle } from "@dyffr/store";
import type { TransportProgressEvent } from "@dyffr/viewsig";

export type GateErrorCode = "INVALID_CEL" | "FUEL_EXHAUSTED" | "WAITER_LIMIT_EXCEEDED" | "GATE_TIMEOUT";

export class GateError extends DyffrDomainError<GateErrorCode> {
  public readonly retryAfterMs?: number | undefined;

  public constructor(code: GateErrorCode, message: string, retryable = false, retryAfterMs?: number) {
    super("GateError", code, message, retryable);
    this.retryAfterMs = retryAfterMs;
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

export interface GateSnapshot<TEntity extends EntityRecord = EntityRecord> {
  readonly entities: readonly TEntity[];
  readonly cas: string;
  readonly upstreamTruncated?: boolean | undefined;
}

export interface GateWaitInput<TEntity extends EntityRecord = EntityRecord> {
  readonly scope: string;
  readonly expr: string;
  readonly timeoutMs: number;
  readonly policy: CompiledEntityPolicy<TEntity>;
  readonly crypto: CryptoProvider;
  readonly poll: () => Promise<GateSnapshot<TEntity>>;
  readonly onProgress?: ((event: TransportProgressEvent) => void) | undefined;
  readonly waiterLock?: FileLockHandle | undefined;
}

export interface GatePollResult<TEntity extends EntityRecord = EntityRecord> {
  readonly satisfied: boolean;
  readonly entities: readonly TEntity[];
  readonly cas: string;
  readonly upstreamTruncated?: boolean | undefined;
  readonly polls: number;
}

export function parseCelSubset(_expr: string): CelAstNode {
  throw new UnimplementedError("parseCelSubset");
}

export function evaluateCelSubset(_ast: CelAstNode, _context: JsonObject, _maxFuel?: number): boolean {
  throw new UnimplementedError("evaluateCelSubset");
}

export function waitForGate<TEntity extends EntityRecord>(
  _input: GateWaitInput<TEntity>,
  _config?: GateConfig,
): Promise<GatePollResult<TEntity>> {
  throw new UnimplementedError("waitForGate");
}
