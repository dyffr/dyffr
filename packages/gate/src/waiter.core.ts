import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CompiledEntityPolicy,
  type CryptoProvider,
  type EntityRecord,
  type JsonObject,
  type JsonValue,
  isJsonArray,
  isJsonObject,
} from "@dyffr/contracts";
import type { FileLockHandle } from "@dyffr/store";
import type { CelAstNode, GateConfig, GatePollResult, GateWaitInput } from "./gate.types";
import { GateError } from "./gate.types";

interface WaiterDeps {
  readonly parseCel: (expr: string) => CelAstNode;
  readonly evalCel: (ast: CelAstNode, context: JsonObject, maxFuel?: number) => boolean;
  readonly tryLock: (lockPath: string) => FileLockHandle | null;
  readonly unlock: (handle: FileLockHandle) => void;
}

function sanitizeEntityForPred<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entity: EntityRecord,
  crypto: CryptoProvider,
  prefix: string,
): JsonObject {
  const entries: [string, JsonValue][] = [];
  for (const [k, v] of Object.entries(entity)) {
    if (v === undefined) continue;
    const path = prefix.length === 0 ? k : `${prefix}.${k}`;
    const cls = policy.fieldClasses[path];
    if (cls === "noise") continue;
    if (cls === "secret") {
      entries.push([k, crypto.hmac(typeof v === "string" ? v : JSON.stringify(v), path)]);
      continue;
    }
    if (isJsonObject(v)) {
      entries.push([k, sanitizeEntityForPred(policy, v, crypto, path)]);
      continue;
    }
    if (isJsonArray(v)) {
      entries.push([k, v]);
      continue;
    }
    entries.push([k, v]);
  }
  return Object.fromEntries(entries);
}

function buildPredContext<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entities: readonly TEntity[],
  crypto: CryptoProvider,
): JsonObject {
  const projected = entities.map((e) => sanitizeEntityForPred(policy, e, crypto, ""));
  if (projected.length === 1 && projected[0] !== undefined) {
    return { ...projected[0], entities: projected };
  }
  return { entities: projected };
}

function acquireWaiterSlot(scope: string, config: GateConfig | undefined, deps: WaiterDeps): FileLockHandle {
  const maxWaiters = config?.maxConcurrentWaiters ?? 8;
  const lockDir = config?.lockDir ?? join(tmpdir(), "dyffr-gate-locks");
  const safeScope = scope.replace(/[^A-Za-z0-9_-]/g, "_");
  for (let slot = 0; slot < maxWaiters; slot++) {
    const handle = deps.tryLock(join(lockDir, `${safeScope}.slot-${String(slot)}.lock`));
    if (handle !== null) return handle;
  }
  throw new GateError("WAITER_LIMIT_EXCEEDED", `Exceeded max concurrent waiters (${String(maxWaiters)})`, true, 500);
}

export async function waitForGateCore<TEntity extends EntityRecord>(
  input: GateWaitInput<TEntity>,
  config: GateConfig | undefined,
  deps: WaiterDeps,
): Promise<GatePollResult<TEntity>> {
  const ast = deps.parseCel(input.expr);
  const ownedLock = input.waiterLock === undefined ? acquireWaiterSlot(input.scope, config, deps) : null;
  const minBackoff = config?.minBackoffMs ?? 250;
  const maxBackoff = config?.maxBackoffMs ?? 5000;
  const deadline = Date.now() + Math.max(0, input.timeoutMs);
  let delay = minBackoff;
  let polls = 0;
  try {
    while (true) {
      polls++;
      const snap = await input.poll();
      const ctx = buildPredContext(input.policy, snap.entities, input.crypto);
      if (deps.evalCel(ast, ctx, config?.maxFuel)) {
        return { ...snap, satisfied: true, polls };
      }
      input.onProgress?.({ progress: polls, message: `gate poll ${String(polls)}: waiting on "${input.expr}"` });
      const remaining = deadline - Date.now();
      if (remaining <= 0) return { ...snap, satisfied: false, polls };
      const jitter = Math.floor(delay * (0.75 + Math.random() * 0.5));
      await Bun.sleep(Math.min(remaining, jitter));
      delay = Math.min(maxBackoff, delay * 2);
    }
  } finally {
    if (ownedLock !== null) deps.unlock(ownedLock);
  }
}
