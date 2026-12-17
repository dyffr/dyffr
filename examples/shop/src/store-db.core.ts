import { constants, closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type JsonValue, StoreError, isJsonArray, isJsonObject, parseJsonValue } from "@dyffr/contracts";
import { scopedEnv } from "@dyffr/mcp";
import type { Order, UpdateOrderInput } from "./store-api.types";

type PersistedOpEntry = { readonly orderId: string; readonly etag: string };

type PersistedBackendState = { readonly rev: number; readonly ops: Record<string, PersistedOpEntry> };

interface BackendState {
  rev: number;
  ops: Record<string, PersistedOpEntry>;
}

export function dbDir(): string | null {
  const dir = scopedEnv("DYFFR_QA_DB");
  return dir !== undefined && dir.length > 0 ? dir : null;
}

function isOrderValue(value: JsonValue): value is Order {
  return isJsonObject(value) && typeof value["id"] === "string";
}

function isPersistedOpEntry(value: JsonValue): value is PersistedOpEntry {
  return isJsonObject(value) && typeof value["orderId"] === "string" && typeof value["etag"] === "string";
}

function isPersistedBackendState(value: JsonValue): value is PersistedBackendState {
  if (!isJsonObject(value)) return false;
  const rev = value["rev"];
  const ops = value["ops"];
  if (typeof rev !== "number" || !Number.isInteger(rev) || rev < 1) return false;
  if (!(ops !== undefined && isJsonObject(ops))) return false;
  return Object.values(ops).every((entry) => entry !== undefined && isPersistedOpEntry(entry));
}

export interface LoadedDbSnapshot {
  readonly orders: Map<string, Order>;
  readonly opIndex: Map<string, { readonly order: Order; readonly etag: string }>;
  rev: number;
}

function loadSeedOrders(): Map<string, Order> {
  const dir = dbDir();
  if (dir !== null) {
    try {
      const parsed = parseJsonValue(readFileSync(join(dir, "orders.json"), "utf8"));
      if (isJsonArray(parsed)) {
        return new Map(parsed.filter(isOrderValue).map((o): [string, Order] => [o.id, o]));
      }
    } catch {
      return seedOrders();
    }
  }
  return seedOrders();
}

function loadBackendState(): BackendState {
  const dir = dbDir();
  if (dir !== null) {
    try {
      const parsed = parseJsonValue(readFileSync(join(dir, "backend-state.json"), "utf8"));
      if (isPersistedBackendState(parsed)) return { rev: parsed.rev, ops: { ...parsed.ops } };
    } catch {
      return { rev: 1, ops: {} };
    }
  }
  return { rev: 1, ops: {} };
}

function seedOrders(): Map<string, Order> {
  const base: Order[] = [
    {
      id: "ord-001",
      customer: "alice",
      tier: "vip",
      status: "pending",
      ship: { city: "NYC", zip: "10001", note: "leave" },
      items: { "sku-9": { sku: "sku-9", qty: 1, price: 50 } },
      etaMin: 25,
      updatedAt: "2026-01-01T00:00:00Z",
      cardToken: "tok_alice_live",
      reqId: "req_a81f",
    },
    {
      id: "ord-002",
      customer: "bob",
      tier: "std",
      status: "pending",
      ship: { city: "SF", zip: "94102", note: "ring" },
      items: { "sku-4": { sku: "sku-4", qty: 2, price: 20 } },
      etaMin: 40,
      updatedAt: "2026-01-01T00:00:00Z",
      cardToken: "tok_bob_live",
      reqId: "req_c92b",
    },
    {
      id: "ord-003",
      customer: "carl",
      tier: "std",
      status: "pending",
      ship: { city: "TX", zip: "73301", note: "gate" },
      items: { "sku-8": { sku: "sku-8", qty: 1, price: 45 } },
      etaMin: 35,
      updatedAt: "2026-01-01T00:00:00Z",
      cardToken: "tok_carl_live",
      reqId: "req_d01a",
    },
    {
      id: "ord-004",
      customer: "dana",
      tier: "std",
      status: "pending",
      ship: { city: "LA", zip: "90001", note: "porch" },
      items: { "sku-2": { sku: "sku-2", qty: 1, price: 80 } },
      etaMin: 18,
      updatedAt: "2026-01-01T00:00:00Z",
      cardToken: "tok_dana_live",
      reqId: "req_e02b",
    },
  ];
  for (let i = 1; i <= 16; i++) {
    const num = String(i).padStart(2, "0");
    base.push({
      id: `spam-${num}`,
      customer: `spam-${num}`,
      tier: "std",
      status: "pending",
      ship: { city: "LA", zip: "90001", note: "spam" },
      items: { "sku-1": { sku: "sku-1", qty: 1, price: 5 } },
      etaMin: 60,
      updatedAt: "2026-01-01T00:00:00Z",
      cardToken: `tok_spam_${num}`,
      reqId: `req_spam_${num}`,
    });
  }
  return new Map(base.map((o) => [o.id, o]));
}

export function applyOrderPatch(existing: Order, input: UpdateOrderInput, nextRev: number): Order {
  const nextItems = { ...existing.items };
  if (input.addSku !== undefined) {
    const prevItem = nextItems[input.addSku];
    nextItems[input.addSku] = {
      sku: input.addSku,
      qty: (prevItem?.qty ?? 0) + (input.qty ?? 1),
      price: prevItem?.price ?? 30,
    };
  }
  return {
    ...existing,
    status: input.status ?? existing.status,
    ship: input.city !== undefined ? { ...existing.ship, city: input.city } : existing.ship,
    items: nextItems,
    updatedAt: `rev-${String(nextRev)}`,
    reqId: `req_${String(nextRev)}`,
  };
}

export function loadSnapshotFromDisk(): LoadedDbSnapshot {
  const orders = loadSeedOrders();
  const saved = loadBackendState();
  const opIndex = new Map<string, { readonly order: Order; readonly etag: string }>();
  for (const [opId, entry] of Object.entries(saved.ops)) {
    const order = orders.get(entry.orderId);
    if (order !== undefined) opIndex.set(opId, { order, etag: entry.etag });
  }
  return { orders, opIndex, rev: Math.max(1, saved.rev) };
}

export function persistSnapshotToDisk(dir: string, snap: LoadedDbSnapshot): void {
  const ops: Record<string, PersistedOpEntry> = {};
  for (const [opId, entry] of snap.opIndex) ops[opId] = { orderId: entry.order.id, etag: entry.etag };
  const suffix = `${String(process.pid)}.${crypto.randomUUID().slice(0, 8)}`;
  const ordersTmp = join(dir, `orders.json.tmp.${suffix}`);
  writeFileSync(ordersTmp, `${JSON.stringify([...snap.orders.values()], null, 2)}\n`, "utf8");
  renameSync(ordersTmp, join(dir, "orders.json"));
  const stateTmp = join(dir, `backend-state.json.tmp.${suffix}`);
  writeFileSync(stateTmp, `${JSON.stringify({ rev: snap.rev, ops })}\n`, "utf8");
  renameSync(stateTmp, join(dir, "backend-state.json"));
}

function hasOwnErrorCode(err: Error): err is Error & { readonly code: string } {
  return "code" in err;
}

export async function withDbLock<T>(dir: string | null, fn: () => T | Promise<T>): Promise<T> {
  if (dir === null) return fn();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lockPath = join(dir, ".shop-db.lock");
  const deadline = Date.now() + 5000;
  while (true) {
    try {
      const fd = openSync(lockPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
      closeSync(fd);
      break;
    } catch (err) {
      if (!(err instanceof Error)) throw err;
      if (!hasOwnErrorCode(err)) throw err;
      if (err.code !== "EEXIST") throw err;
      if (Date.now() >= deadline) throw new StoreError("LOCK_CONTENTION", "Timed out acquiring shop DB lock");
      await Bun.sleep(5);
    }
  }
  try {
    return await fn();
  } finally {
    try {
      unlinkSync(lockPath);
    } catch (unlockErr) {
      void unlockErr;
    }
  }
}

export function seedDbDir(dir: string): void {
  try {
    if (existsSync(join(dir, "orders.json"))) return;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    persistSnapshotToDisk(dir, loadSnapshotFromDisk());
  } catch {
    return;
  }
}
