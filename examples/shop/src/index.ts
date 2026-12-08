import { serveCli } from "@dyffr/cli";
import { serveMcp } from "@dyffr/mcp";
import { type SdkApp, Store, dyffr } from "@dyffr/sdk";
import { z } from "zod";
import { type Order, type OrderFilters, type StoreApi, type UpdateOrderInput, createStoreApi } from "./store-api";

const api: StoreApi = createStoreApi();

const OrderPolicy = dyffr.bind<Order>("Order", {
  key: "id",
  identity: ["customer", "tier"],
  volatile: ["etaMin", "updatedAt"],
  secret: ["cardToken"],
  noise: ["reqId"],
  keyedMaps: { items: "sku" },
});

const OrdersFilters = z.object({
  status: z.string().optional(),
  tier: z.string().optional(),
});

const UpdateOrderArgs = z.object({
  id: z.string(),
  status: z.enum(["pending", "packed", "shipped", "canceled"]).optional(),
  addSku: z.string().optional(),
  qty: z.number().int().positive().optional(),
  city: z.string().optional(),
});

export const shopApp: SdkApp = dyffr
  .app({ name: "shop", version: 1, store: Store.auto("shop") })
  .authz(async (ctx) => ({
    principal: ctx.headers["x-staff-id"] ?? "staff-default",
    scope: ctx.headers["x-warehouse-role"] ?? "fulfillment",
  }))
  .entity(OrderPolicy)
  .query<OrderFilters>("orders", {
    filters: OrdersFilters,
    priority: (o) => (o.tier === "vip" ? 0 : 1),
    fetch: async ({ filters, keys, ifNoneMatchCas }) => {
      const res = await api.listOrders(filters, keys, { ifNoneMatchCas });
      return res.notModified ? { notModified: true } : { entities: res.items, cas: res.etag };
    },
  })
  .mutate<UpdateOrderInput>("updateOrder", {
    args: UpdateOrderArgs,
    readScope: "orders",
    writeScope: (a) => ({ status: a.status }),
    targetKey: (a) => a.id,
    requiredFields: (a) => [
      ...(a.status !== undefined ? ["status"] : []),
      ...(a.addSku !== undefined || a.qty !== undefined ? ["items"] : []),
      ...(a.city !== undefined ? ["ship"] : []),
    ],
    requireOpId: true,
    run: async ({ args, cas, opId }) => api.patchOrder(args.id, args, { ifMatch: cas, idempotencyKey: opId }),
    reconcile: async ({ opId }) => {
      const found = await api.findOrderByOpId(opId);
      return found ? { entities: [found.order], cas: found.etag } : null;
    },
  });

if (import.meta.main) {
  if (process.argv[2] === "mcp") await serveMcp(shopApp);
  else process.exit(await serveCli(shopApp));
}
