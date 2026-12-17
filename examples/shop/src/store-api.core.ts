import { StoreError } from "@dyffr/contracts";
import { scopedEnv } from "@dyffr/mcp";
import type { OrderFilters, StoreApi, UpdateOrderInput } from "./store-api.types";
import {
  type LoadedDbSnapshot,
  applyOrderPatch,
  dbDir,
  loadSnapshotFromDisk,
  persistSnapshotToDisk,
  seedDbDir,
  withDbLock,
} from "./store-db.core";

export function createStoreApi(): StoreApi {
  const initialDir = dbDir();
  if (initialDir !== null) seedDbDir(initialDir);
  const memSnap = loadSnapshotFromDisk();
  const getSnap = (): LoadedDbSnapshot => (initialDir !== null ? loadSnapshotFromDisk() : memSnap);

  const persist = (snap: LoadedDbSnapshot): void => {
    if (initialDir !== null) persistSnapshotToDisk(initialDir, snap);
  };

  return {
    listOrders: async (filters: OrderFilters, keys?: readonly string[], opts?: { readonly ifNoneMatchCas?: string | undefined }) =>
      withDbLock(initialDir, () => {
        const snap = getSnap();
        const etag = `v${String(snap.rev)}`;
        if (opts?.ifNoneMatchCas === etag) return { notModified: true };
        const items = [...snap.orders.values()].filter((o) => {
          if (keys !== undefined && keys.length > 0 && !keys.includes(o.id)) return false;
          if (filters.status !== undefined && o.status !== filters.status) return false;
          if (filters.tier !== undefined && o.tier !== filters.tier) return false;
          return true;
        });
        return { items, etag };
      }),
    patchOrder: async (
      id: string,
      input: UpdateOrderInput,
      opts: { readonly ifMatch: string | null; readonly idempotencyKey: string | null },
    ) =>
      withDbLock(initialDir, () => {
        const snap = getSnap();
        if (opts.idempotencyKey !== null) {
          const prev = snap.opIndex.get(opts.idempotencyKey);
          if (prev !== undefined) return { kind: "committed", cas: prev.etag, entities: [...snap.orders.values()] };
        }
        const currentEtag = `v${String(snap.rev)}`;
        if (opts.ifMatch !== null && opts.ifMatch !== currentEtag) {
          return { kind: "cas_conflict", actualCas: currentEtag, entities: [...snap.orders.values()] };
        }
        const existing = snap.orders.get(id);
        if (existing === undefined) {
          return { kind: "rejected", code: "NOT_FOUND", message: `Order "${id}" not found`, retryable: false };
        }
        snap.rev++;
        const next = applyOrderPatch(existing, input, snap.rev);
        snap.orders.set(id, next);
        const nextEtag = `v${String(snap.rev)}`;
        if (opts.idempotencyKey !== null) snap.opIndex.set(opts.idempotencyKey, { order: next, etag: nextEtag });
        persist(snap);
        if (scopedEnv("DYFFR_QA_FAULT") === "drop_after_commit") {
          throw new StoreError("IO_ERROR", "simulated backend fault: response dropped after commit (drop_after_commit)");
        }
        return { kind: "committed", cas: nextEtag, entities: [...snap.orders.values()] };
      }),
    findOrderByOpId: async (opId: string) => withDbLock(initialDir, () => getSnap().opIndex.get(opId) ?? null),
    previewPatchOrder: (id: string, input: UpdateOrderInput) => {
      const snap = getSnap();
      const existing = snap.orders.get(id);
      if (existing === undefined) return [];
      return [applyOrderPatch(existing, input, snap.rev + 1)];
    },
  };
}
