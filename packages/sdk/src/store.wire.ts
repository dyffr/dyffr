import type { StoreFactory } from "./sdk.types";
import { createStoreFactoryCore } from "./store.core";

export const Store: StoreFactory = createStoreFactoryCore();
