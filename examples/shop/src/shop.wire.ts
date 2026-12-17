import type { EntityRecord, JsonObject, JsonSchemaSpec, JsonValue, StandardSchemaResult, TransportApp } from "@dyffr/contracts";
import { Store, type StoreAutoOptions, dyffr } from "@dyffr/sdk";
import { createStoreApi } from "./store-api.core";
import type { Order } from "./store-api.types";

interface OrderFilterArgs extends EntityRecord {
  readonly status?: string | undefined;
  readonly tier?: string | undefined;
}

interface UpdateOrderArgs extends EntityRecord {
  readonly id: string;
  readonly status?: Order["status"] | undefined;
  readonly city?: string | undefined;
  readonly addSku?: string | undefined;
  readonly qty?: number | undefined;
}

const FiltersSchema: JsonSchemaSpec<OrderFilterArgs> = {
  type: "object",
  properties: { status: { type: "string" }, tier: { type: "string" } },
  decode: (v: JsonObject): StandardSchemaResult<OrderFilterArgs> => ({
    value: {
      status: typeof v["status"] === "string" ? v["status"] : undefined,
      tier: typeof v["tier"] === "string" ? v["tier"] : undefined,
    },
  }),
};

function optionalString(v: JsonObject, key: string): string | undefined {
  const raw = v[key];
  return typeof raw === "string" ? raw : undefined;
}

function decodeUpdateStatus(s: JsonValue | undefined): Order["status"] | undefined {
  if (s === "pending" || s === "packed" || s === "shipped" || s === "canceled") return s;
  return undefined;
}

const UpdateSchema: JsonSchemaSpec<UpdateOrderArgs> = {
  type: "object",
  properties: {
    id: { type: "string" },
    status: { type: "string", enum: ["pending", "packed", "shipped", "canceled"] },
    city: { type: "string" },
    addSku: { type: "string" },
    qty: { type: "integer" },
  },
  required: ["id"],
  decode: (v: JsonObject): StandardSchemaResult<UpdateOrderArgs> => {
    const id = v["id"];
    if (typeof id !== "string" || id.length === 0) return { issues: [{ message: "id is required", path: ["id"] }] };
    const rawSku = v["addSku"];
    if (rawSku !== undefined && (typeof rawSku !== "string" || rawSku.length === 0)) {
      return { issues: [{ message: "addSku must be a non-empty string", path: ["addSku"] }] };
    }
    const rawQty = v["qty"];
    if (rawQty !== undefined && (typeof rawQty !== "number" || !Number.isInteger(rawQty) || rawQty <= 0)) {
      return { issues: [{ message: "qty must be a positive integer", path: ["qty"] }] };
    }
    return {
      value: {
        id,
        status: decodeUpdateStatus(v["status"]),
        city: optionalString(v, "city"),
        addSku: optionalString(v, "addSku"),
        qty: typeof rawQty === "number" ? rawQty : undefined,
      },
    };
  },
};

const OrderPolicy = dyffr.bind<Order>(
  "Order",
  {
    key: "id",
    identity: ["customer", "tier"],
    volatile: ["etaMin", "updatedAt"],
    secret: ["cardToken"],
    noise: ["reqId"],
    keyedMaps: { items: "sku" },
  },
  ["id", "customer", "tier", "status", "ship", "items", "etaMin", "updatedAt", "cardToken", "reqId"],
);

export function createShopApp(storeOptions?: StoreAutoOptions): TransportApp {
  const storeApi = createStoreApi();
  return dyffr
    .app({ name: "shop", version: 1, store: Store.auto("shop", storeOptions) })
    .authz(async (ctx) => ({
      principal: ctx.headers["x-staff-id"] ?? "staff-default",
      scope: ctx.headers["x-warehouse-role"] ?? "fulfillment",
    }))
    .entity(OrderPolicy)
    .query("orders", {
      filters: FiltersSchema,
      priority: (o) => (o.tier === "vip" ? 0 : 1),
      fetch: async ({ filters, keys, ifNoneMatchCas }) => {
        const res = await storeApi.listOrders(filters, keys, { ifNoneMatchCas });
        if (res.notModified === true) return { notModified: true };
        return { entities: res.items, cas: res.etag };
      },
    })
    .mutate("updateOrder", {
      args: UpdateSchema,
      readScope: "orders",
      writeScope: (a) => ({ status: a.status }),
      targetKey: (a) => a.id,
      requiredFields: (a) => {
        const req: string[] = [];
        if (a.status !== undefined) req.push("status");
        if (a.city !== undefined) req.push("ship.city");
        if (a.addSku !== undefined) req.push("items");
        return req;
      },
      requireOpId: true,
      plan: ({ args }) => storeApi.previewPatchOrder(args.id, args),
      run: async ({ args, cas, opId }) => storeApi.patchOrder(args.id, args, { ifMatch: cas, idempotencyKey: opId }),
      reconcile: async ({ opId }) => {
        const found = await storeApi.findOrderByOpId(opId);
        if (found === null) return null;
        const snap = await storeApi.listOrders({});
        return { entities: snap.notModified === true ? [found.order] : snap.items, cas: found.etag };
      },
    });
}

export const shopApp: TransportApp = createShopApp();
