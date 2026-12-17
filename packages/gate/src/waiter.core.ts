import { chmodSync, mkdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CompiledEntityPolicy,
  type CryptoProvider,
  type EntityRecord,
  type JsonObject,
  blake3Digest,
  encodeBase64Url,
  encodeUtf8,
} from "@dyffr/contracts";
import type { FileLockHandle } from "@dyffr/store";
import type { CelAstNode, GateConfig, GatePollResult, GateWaitInput } from "./gate.types";
import { GateError } from "./gate.types";

interface WaiterDeps {
  readonly parseCel: (expr: string) => CelAstNode;
  readonly evalCel: (ast: CelAstNode, context: JsonObject, maxFuel?: number) => boolean;
  readonly projectPred: <T extends EntityRecord>(
    policy: CompiledEntityPolicy<T>,
    entity: EntityRecord,
    crypto: CryptoProvider,
  ) => JsonObject;
  readonly tryLock: (lockPath: string) => FileLockHandle | null;
  readonly unlock: (handle: FileLockHandle) => void;
}

function buildPredContext<TEntity extends EntityRecord>(
  policy: CompiledEntityPolicy<TEntity>,
  entities: readonly TEntity[],
  crypto: CryptoProvider,
  projectPred: WaiterDeps["projectPred"],
): JsonObject {
  const projected = entities.map((e) => projectPred(policy, e, crypto));
  if (projected.length === 1 && projected[0] !== undefined) {
    return { ...projected[0], entities: projected };
  }
  return { entities: projected };
}

function ensurePrivateLockDir(lockDir: string): void {
  mkdirSync(lockDir, { recursive: true, mode: 0o700 });
  const uid = process.getuid?.();
  const st = statSync(lockDir);
  if (uid !== undefined && st.uid !== uid) throw new GateError("WAITER_LIMIT_EXCEEDED", "Unsafe gate lock directory ownership");
  chmodSync(lockDir, 0o700);
}

function acquireWaiterSlot(scope: string, config: GateConfig | undefined, deps: WaiterDeps): FileLockHandle {
  const maxWaiters = config?.maxConcurrentWaiters ?? 8;
  const uidSuffix = String(process.getuid?.() ?? 0);
  const lockDir = config?.lockDir ?? join(tmpdir(), `dyffr-gate-locks-${uidSuffix}`);
  ensurePrivateLockDir(lockDir);
  const safeScope = encodeBase64Url(blake3Digest(encodeUtf8(scope), 16));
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
      const ctx = buildPredContext(input.policy, snap.entities, input.crypto, deps.projectPred);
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
