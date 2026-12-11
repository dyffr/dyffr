import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Order, OrderFilters, StoreApi, UpdateOrderInput } from "./store-api.types";

// Durable simulated-API-backend state (docs/dyffr-qa.architecture.md: world/db
// holds "Seeded SQLite / simulated API backend state"). The harness seeds
// $DYFFR_QA_DB/orders.json; the backend must load it and persist commits so
// CAS epochs, idempotency keys, and reconcile survive process restarts.
interface PersistedOpEntry {
  readonly orderId: string;
  readonly etag: string;
}

interface BackendState {
  rev: number;
  ops: Record<string, PersistedOpEntry>;
}

function dbDir(): string | null {
  const dir = process.env["DYFFR_QA_DB"];
  return dir !== undefined && dir.length > 0 ? dir : null;
}

function loadSeedOrders(): Map<string, Order> {
  const dir = dbDir();
  if (dir !== null) {
    try {
      const parsed: unknown = JSON.parse(readFileSync(join(dir, "orders.json"), "utf8"));
      if (Array.isArray(parsed) && parsed.length > 0) {
        return new Map((parsed as Order[]).map((o) => [o.id, o]));
      }
    } catch {
      // Fall back to the in-memory seed below.
    }
  }
  return seedOrders();
}

function loadBackendState(): BackendState {
  const dir = dbDir();
  if (dir !== null) {
    try {
      const parsed = JSON.parse(readFileSync(join(dir, "backend-state.json"), "utf8")) as BackendState;
      if (
        typeof parsed.rev === "number" &&
        Number.isInteger(parsed.rev) &&
        parsed.rev >= 1 &&
        typeof parsed.ops === "object" &&
        parsed.ops !== null
      ) {
        return parsed;
      }
    } catch {
      // Fresh state below.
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

function applyOrderPatch(existing: Order, input: UpdateOrderInput, nextRev: number): Order {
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

export function createStoreApi(): StoreApi {
  const orders = loadSeedOrders();
  const saved = loadBackendState();
  const opIndex = new Map<string, { readonly order: Order; readonly etag: string }>();
  for (const [opId, entry] of Object.entries(saved.ops)) {
    const order = orders.get(entry.orderId);
    if (order !== undefined) opIndex.set(opId, { order, etag: entry.etag });
  }
  let rev = Math.max(1, saved.rev);

  const persist = (): void => {
    const dir = dbDir();
    if (dir === null) return;
    const ops: Record<string, PersistedOpEntry> = {};
    for (const [opId, entry] of opIndex) ops[opId] = { orderId: entry.order.id, etag: entry.etag };
    const tmp = join(dir, "backend-state.json.tmp");
    writeFileSync(tmp, `${JSON.stringify({ rev, ops })}\n`, "utf8");
    renameSync(tmp, join(dir, "backend-state.json"));
    writeFileSync(join(dir, "orders.json"), `${JSON.stringify([...orders.values()], null, 2)}\n`, "utf8");
  };

  return {
    listOrders: async (filters: OrderFilters, keys?: readonly string[], opts?: { readonly ifNoneMatchCas?: string | undefined }) => {
      const etag = `v${String(rev)}`;
      if (opts?.ifNoneMatchCas === etag) return { notModified: true };
      const items = [...orders.values()].filter((o) => {
        if (keys !== undefined && keys.length > 0 && !keys.includes(o.id)) return false;
        if (filters.status !== undefined && o.status !== filters.status) return false;
        if (filters.tier !== undefined && o.tier !== filters.tier) return false;
        return true;
      });
      return { items, etag };
    },
    patchOrder: async (
      id: string,
      input: UpdateOrderInput,
      opts: { readonly ifMatch: string | null; readonly idempotencyKey: string | null },
    ) => {
      if (opts.idempotencyKey !== null) {
        const prev = opIndex.get(opts.idempotencyKey);
        if (prev !== undefined) return { kind: "committed", cas: prev.etag, entities: [...orders.values()] };
      }
      const currentEtag = `v${String(rev)}`;
      if (opts.ifMatch !== null && opts.ifMatch !== currentEtag) {
        return { kind: "cas_conflict", actualCas: currentEtag, entities: [...orders.values()] };
      }
      const existing = orders.get(id);
      if (existing === undefined) return { kind: "rejected", code: "NOT_FOUND", message: `Order "${id}" not found`, retryable: false };
      rev++;
      const next = applyOrderPatch(existing, input, rev);
      orders.set(id, next);
      const nextEtag = `v${String(rev)}`;
      if (opts.idempotencyKey !== null) opIndex.set(opts.idempotencyKey, { order: next, etag: nextEtag });
      persist();
      // Simulated backend fault: the commit lands (durably), but the response is
      // dropped before it reaches the caller (docs/dyffr-qa.architecture.md,
      // Slot 03). The WAL intent stays PENDING, forcing Exit 6 `?! <op_id>`; a
      // retry with the same op-id reconciles through findOrderByOpId.
      if (process.env["DYFFR_QA_FAULT"] === "drop_after_commit") {
        throw new Error("simulated backend fault: response dropped after commit (drop_after_commit)");
      }
      return { kind: "committed", cas: nextEtag, entities: [...orders.values()] };
    },
    findOrderByOpId: async (opId: string) => opIndex.get(opId) ?? null,
    previewPatchOrder: (id: string, input: UpdateOrderInput) => {
      const existing = orders.get(id);
      if (existing === undefined) return [];
      return [applyOrderPatch(existing, input, rev + 1)];
    },
  };
}
