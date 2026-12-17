#!/usr/bin/env bash
# QA agent-04: Every FIRST mutation through the documented @dyffr/sdk fluent pipeline
# (dyffr.app(...).authz(...).entity(...).query(...).mutate(...) per demo.md §1) exits 1
# INTERNAL_ERROR ("walRes.status" crash inside the WAL/mutate pipeline) AFTER the driver's
# run() has already committed the write — silent commit + error report.
# Exit 0 = reproduced. Exit 1 = clean.
set -u
W=/tmp/qa-sessions/landing-qa/world-04
PACK=/tmp/qa-sessions/landing-qa/world/npm-pack
WORK=$(mktemp -d /tmp/lqa-agent04-mut.XXXX)
cd "$WORK"

cat > package.json <<EOF
{
  "name": "repro-mutate", "type": "module",
  "dependencies": {
    "@dyffr/sdk": "1.0.0", "@dyffr/cli": "1.0.0", "@dyffr/mcp": "1.0.0",
    "@dyffr/codec": "1.0.0", "@dyffr/viewsig": "1.0.0", "@dyffr/contracts": "1.0.0",
    "@dyffr/store": "1.0.0", "@dyffr/wal": "1.0.0", "@dyffr/gate": "1.0.0", "@dyffr/merkle": "1.0.0",
    "zod": "^3.23.0"
  },
  "overrides": {
    "@dyffr/contracts": "file:$PACK/dyffr-contracts.tgz",
    "@dyffr/viewsig": "file:$PACK/dyffr-viewsig.tgz",
    "@dyffr/codec": "file:$PACK/dyffr-codec.tgz",
    "@dyffr/merkle": "file:$PACK/dyffr-merkle.tgz",
    "@dyffr/store": "file:$PACK/dyffr-store.tgz",
    "@dyffr/store-redis": "file:$PACK/dyffr-store-redis.tgz",
    "@dyffr/store-s3": "file:$PACK/dyffr-store-s3.tgz",
    "@dyffr/wal": "file:$PACK/dyffr-wal.tgz",
    "@dyffr/gate": "file:$PACK/dyffr-gate.tgz",
    "@dyffr/cli": "file:$PACK/dyffr-cli.tgz",
    "@dyffr/mcp": "file:$PACK/dyffr-mcp.tgz",
    "@dyffr/sdk": "file:$PACK/dyffr-sdk.tgz"
  }
}
EOF
export XDG_CACHE_HOME="$WORK/xdg-cache" XDG_STATE_HOME="$WORK/xdg-state" DYFFR_QA_DB="$WORK/db" DYFFR_QA_WORLD="$W" TZ=UTC
mkdir -p "$WORK/xdg-cache" "$WORK/xdg-state" "$WORK/db"
bun install --offline >/dev/null 2>&1 || { echo "INSTALL FAILED"; exit 1; }

cat > repro.mjs <<'EOF'
import { dyffr, Store } from "@dyffr/sdk";
import { z } from "zod";

let failed = 0;
const check = (name, cond) => { console.log((cond ? "REPRODUCED" : "clean") + ": " + name); if (cond) failed++; };

for (const storeKind of ["memory", "auto"]) {
  const orders = new Map([["ord-001", { id: "ord-001", customer: "alice", tier: "vip", status: "pending", etaMin: 25, updatedAt: 111, cardToken: "tok-1", reqId: "r1", items: {} }]]);
  let txRev = 1;
  const opIds = new Map();
  // Exactly the demo.md §1 shape (sparse policy overlay, Zod args, requireOpId, reconcile hook)
  const OrderPolicy = dyffr.bind("Order", { key: "id", identity: ["customer", "tier"], volatile: ["etaMin", "updatedAt"], secret: ["cardToken"], noise: ["reqId"], keyedMaps: { items: "sku" } });
  const UpdateOrderArgs = z.object({ id: z.string(), status: z.enum(["pending","packed","shipped","canceled"]).optional(), addSku: z.string().optional(), qty: z.number().int().positive().optional() });
  const app = dyffr.app({ name: "shop", version: 1, store: storeKind === "memory" ? Store.memory("shop") : Store.auto("shop") })
    .authz(async (ctx) => ({ principal: ctx.headers?.["x-staff-id"] ?? "staff-default", scope: ctx.headers?.["x-warehouse-role"] ?? "fulfillment" }))
    .entity(OrderPolicy)
    .query("orders", {
      filters: z.object({}), priority: (o) => (o.tier === "vip" ? 0 : 1),
      fetch: async () => ({ entities: [...orders.values()], cas: String(txRev) }),
    })
    .mutate("updateOrder", {
      args: UpdateOrderArgs, readScope: "orders", writeScope: (a) => ({ status: a.status }),
      targetKey: (a) => a.id, requireOpId: true,
      run: async ({ args, cas, opId }) => {
        const o = orders.get(args.id);
        if (args.addSku) o.items[args.addSku] = { qty: args.qty ?? 1, price: 30 };
        txRev++; opIds.set(opId, JSON.parse(JSON.stringify(o)));
        return { entities: [o], cas: String(txRev) };
      },
      reconcile: async ({ opId }) => { const f = opIds.get(opId); return f ? { entities: [f], cas: String(txRev) } : null; },
    });
  const ctx = { headers: {} };
  // sanity: query works through the same pipeline
  const q1 = await app.invoke({ command: "orders", args: { filters: {} }, sync: { fields: ["status", "items"], budget: 75 } }, ctx);
  console.log(`[store=${storeKind}] sanity query:`, q1.outcome, q1.frame?.text?.split("\n")[0]);
  // FIRST mutate (demo Turn 4c/5 shape: args + _sync op_id)
  const m1 = await app.invoke({ command: "updateOrder", args: { id: "ord-001", addSku: "sku-7", qty: 1 }, sync: { opId: "op-12" } }, ctx);
  const committed = !!orders.get("ord-001").items["sku-7"];
  console.log(`[store=${storeKind}] FIRST mutate:`, m1.outcome, "exit:", m1.exitCode, JSON.stringify(m1.error ?? m1.frame?.text).slice(0, 200), "| backend committed sku-7:", committed);
  check(`[store=${storeKind}] first mutate returns outcome=ERROR/INTERNAL_ERROR (doc: frame + exit 0 on first attempt)`,
    m1.outcome === "ERROR" && (m1.error?.code === "INTERNAL_ERROR"));
  check(`[store=${storeKind}] driver run() side effect COMMITTED despite reported error (silent commit)`, committed);
}
process.exit(failed >= 2 ? 0 : 1);
EOF
bun repro.mjs
RC=$?
echo "repro exit: $RC (0 = reproduced)"
exit $RC
