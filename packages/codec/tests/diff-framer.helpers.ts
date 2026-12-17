import type { DiffOp, EntityRecord, JsonObject } from "@dyffr/contracts";

export const ORDERS_SCOPE: string = "ordersScope12345678901";

export function makeRemoveOps(n: number): readonly DiffOp[] {
  const ops: DiffOp[] = [];
  for (let i = 1; i <= n; i++) {
    ops.push({ kind: "remove", key: `spam-${String(i).padStart(2, "0")}` });
  }
  return ops;
}

export function applyKeyedOpsToSlice(
  prev: readonly JsonObject[],
  ops: readonly DiffOp[],
  currFullByKey: ReadonlyMap<string, JsonObject>,
  keyField: string,
): readonly string[] {
  const visible = new Set<string>(prev.map((e) => String(e[keyField] ?? "")));
  for (const op of ops) {
    if (op.kind === "add" || op.kind === "reveal") visible.add(op.key);
    else if (op.kind === "remove") visible.delete(op.key);
  }
  const hasHide = ops.find((op): op is Extract<DiffOp, { readonly kind: "hide" }> => op.kind === "hide");
  if (hasHide !== undefined) {
    const out: string[] = [];
    for (const key of currFullByKey.keys()) {
      if (visible.has(key)) out.push(key);
    }
    return out;
  }
  return [...visible];
}

export function mkDataset(mutCount: number, tag: string): EntityRecord[] {
  const out: EntityRecord[] = [];
  for (let i = 0; i < 100; i++) {
    out.push({
      id: `ord-${String(i + 1).padStart(3, "0")}`,
      tier: "std",
      status: i < mutCount ? tag : "open",
      ship: `addr-${i}`,
      items: [{ sku: "sku-1", qty: 1 }],
      etaMin: i === 0 ? 25 : 99,
      updatedAt: 1,
      reqId: `r-${i}`,
      cardToken: `c-${i}`,
    });
  }
  return out;
}
