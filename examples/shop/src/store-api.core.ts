import type { Order, OrderFilters, StoreApi, UpdateOrderInput } from "./store-api.types";

function seedOrders(): Map<string, Order> {
  return new Map<string, Order>([
    [
      "ord-001",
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
    ],
    [
      "ord-002",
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
    ],
  ]);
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
  const orders = seedOrders();
  const opIndex = new Map<string, { readonly order: Order; readonly etag: string }>();
  let rev = 1;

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
      return { kind: "committed", cas: nextEtag, entities: [...orders.values()] };
    },
    findOrderByOpId: async (opId: string) => opIndex.get(opId) ?? null,
  };
}
