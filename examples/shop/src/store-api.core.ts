import { UnimplementedError } from "@dyffr/contracts";
import type { StoreApi } from "./store-api.types";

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
