import { UnimplementedError } from "@dyffr/sdk";

type OrderItem = {
  readonly sku: string;
  readonly qty: number;
  readonly price: number;
};

type OrderShipping = {
  readonly city: string;
  readonly zip: string;
  readonly note: string;
};

export type Order = {
  readonly id: string;
  readonly customer: string;
  readonly tier: "vip" | "std";
  readonly status: "pending" | "packed" | "shipped" | "canceled";
  readonly ship: OrderShipping;
  readonly items: Readonly<Record<string, OrderItem>>;
  readonly etaMin: number;
  readonly updatedAt: string;
  readonly cardToken: string;
  readonly reqId: string;
};

export type OrderFilters = {
  readonly status?: string | undefined;
  readonly tier?: string | undefined;
};

export type UpdateOrderInput = {
  readonly id: string;
  readonly status?: "pending" | "packed" | "shipped" | "canceled" | undefined;
  readonly addSku?: string | undefined;
  readonly qty?: number | undefined;
  readonly city?: string | undefined;
};

type ListOrdersResult =
  | { readonly notModified: true }
  | { readonly notModified?: false | undefined; readonly items: readonly Order[]; readonly etag: string };

type PatchOrderResult = { readonly kind: "committed"; readonly cas: string; readonly entities: readonly Order[] };

export interface StoreApi {
  listOrders(
    filters: OrderFilters,
    keys?: readonly string[],
    opts?: { readonly ifNoneMatchCas?: string | undefined },
  ): Promise<ListOrdersResult>;
  patchOrder(
    id: string,
    input: UpdateOrderInput,
    opts: { readonly ifMatch: string | null; readonly idempotencyKey: string | null },
  ): Promise<PatchOrderResult>;
  findOrderByOpId(opId: string): Promise<{ readonly order: Order; readonly etag: string } | null>;
}

export function createStoreApi(): StoreApi {
  return {
    listOrders: () => {
      throw new UnimplementedError("StoreApi.listOrders");
    },
    patchOrder: () => {
      throw new UnimplementedError("StoreApi.patchOrder");
    },
    findOrderByOpId: () => {
      throw new UnimplementedError("StoreApi.findOrderByOpId");
    },
  };
}
