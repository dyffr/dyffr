import type { CompiledEntityPolicy, EntityRecord } from "@dyffr/contracts";
import { bindEntityPolicy } from "../src/index";

export function makeShopPolicy(): CompiledEntityPolicy<EntityRecord> {
  return bindEntityPolicy(
    "order",
    {
      key: "id",
      volatile: ["etaMin", "updatedAt"],
      noise: ["reqId"],
      secret: ["cardToken"],
      keyedMaps: { items: "sku" },
      priorityRanks: [{ path: "tier", map: { vip: 0, std: 1 }, defaultRank: 2 }],
    },
    ["id", "tier", "status", "ship", "items", "etaMin", "updatedAt", "reqId", "cardToken"],
  );
}

export function makeOrder(id: string, tier: "vip" | "std", status: string, etaMin: number, updatedAt: number): EntityRecord {
  return {
    id,
    tier,
    status,
    ship: `addr-${id}-payload-padding-to-size-window-cleanly`,
    items: [{ sku: `sku-${id}`, qty: 1 }],
    etaMin,
    updatedAt,
    reqId: `req-${id}`,
    cardToken: `sec-${id}`,
  };
}
