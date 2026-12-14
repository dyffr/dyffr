#!/usr/bin/env bash
# QA agent-04: codec.frame() never emits delta ops for CHANGED upstream state. With a valid
# matching `prev` baseline and a changed current state it always falls back to a full
# snapshot (kind "snapshot", every entity re-inserted with `+`) — transition-diff ops
# (`~ k /f: old→new`, `+ /p v`, `- /p`, `>`, `<`) are unreachable whenever state changes.
# Contrast: identical prev/curr state DOES yield an empty kind:"delta" — the diff path
# itself exists but is dead for actual changes. Corroborated end-to-end through
# @dyffr/sdk app.invoke() delta poll (since token + upstream change -> full snapshot).
# Exit 0 = reproduced. Exit 1 = clean.
set -u
W=/tmp/qa-sessions/landing-qa/world-04
PACK=/tmp/qa-sessions/landing-qa/world/npm-pack
WORK=$(mktemp -d /tmp/lqa-agent04-delta.XXXX)
cd "$WORK"

cat > package.json <<EOF
{
  "name": "repro-delta", "type": "module",
  "dependencies": {
    "@dyffr/codec": "1.0.0", "@dyffr/viewsig": "1.0.0", "@dyffr/contracts": "1.0.0",
    "@dyffr/sdk": "1.0.0", "@dyffr/cli": "1.0.0", "@dyffr/mcp": "1.0.0",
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
export XDG_CACHE_HOME="$W/xdg-cache" XDG_STATE_HOME="$W/xdg-state" DYFFR_QA_DB="$W/db" DYFFR_QA_WORLD="$W" TZ=UTC
bun install --offline >/dev/null 2>&1 || { echo "INSTALL FAILED"; exit 1; }

cat > repro.mjs <<'EOF'
import { createCodec, computeScope, bindEntityPolicy } from "@dyffr/codec";
import { dyffr, Store } from "@dyffr/sdk";
import { z } from "zod";

let failed = 0;
const check = (name, cond) => { console.log((cond ? "REPRODUCED" : "clean") + ": " + name); if (cond) failed++; };

// ---- Part A: pure-core codec.frame() with documented prev shape (demo.md:350-356 / architecture.md:82) ----
const policy = bindEntityPolicy("Order", {
  key: "id", identity: ["customer", "tier"], volatile: ["etaMin", "updatedAt"],
  secret: ["cardToken"], noise: ["reqId"], keyedMaps: { items: "sku" },
});
const codec = createCodec(policy, { crypto: { hmac: (v) => "hmac:test" } });
const e1 = { id: "o1", customer: "alice", tier: "vip", status: "pending", etaMin: 25, updatedAt: 111, cardToken: "t1", items: { "sku-9": { qty: 1, price: 50 } } };
const e1b = { ...e1, status: "shipped" };
const scope = computeScope(1, "orders", {}, { principal: "staff-default", scope: "fulfillment" }, codec.schemaHash);
const view = { fields: ["status", "items"] };
const st = codec.hashState(1, [e1]);
const snap = codec.frame({ scope, prev: null, curr: { state: st, cas: "v1", entities: [e1], upstreamTruncated: false }, view });
console.log("A: snapshot token =", snap.token, "kind =", snap.kind);
// prev exactly per demo.md:352: { state, cas, entities, viewSig? } — CHANGED current state
const d = codec.frame({
  scope,
  prev: { state: st, cas: "v1", entities: [e1] },
  curr: { state: codec.hashState(1, [e1b]), cas: "v2", entities: [e1b], upstreamTruncated: false },
  view,
});
console.log("A: frame-with-prev(CHANGED state) kind =", d.kind, "| text =", JSON.stringify(d.text));
check("codec.frame with valid prev + CHANGED state returns full snapshot (doc: `~` transition ops)", d.kind !== "delta" && d.text.includes("+ o1") && !d.text.includes("~ o1"));
// contrast: IDENTICAL prev/curr state DOES emit an empty delta — diff machinery exists but is dead for changes
const same = codec.frame({ scope, prev: { state: st, cas: "v1", entities: [e1] }, curr: { state: st, cas: "v1", entities: [e1] }, view });
console.log("A: frame-with-prev(IDENTICAL state) kind =", same.kind, "| text =", JSON.stringify(same.text));
check("contrast: identical state yields kind=delta, changed state does not (diff path dead on change)", same.kind === "delta");

// ---- Part B: end-to-end through @dyffr/sdk query pipeline (landing-copy.md:207 promises `~` on field change) ----
const orders = new Map([
  ["ord-001", { id: "ord-001", customer: "alice", tier: "vip", status: "pending", etaMin: 25, cardToken: "t1", items: { "sku-9": { qty: 1, price: 50 } } }],
  ["ord-002", { id: "ord-002", customer: "bob", tier: "std", status: "pending", etaMin: 40, cardToken: "t2", items: { "sku-4": { qty: 2, price: 20 } } }],
]);
let txRev = 1;
const OrderPolicy = dyffr.bind("Order", { key: "id", identity: ["customer", "tier"], volatile: ["etaMin", "updatedAt"], secret: ["cardToken"], noise: ["reqId"], keyedMaps: { items: "sku" } });
const app = dyffr.app({ name: "shop", version: 1, store: Store.memory("shop") })
  .authz(async () => ({ principal: "staff-default", scope: "fulfillment" }))
  .entity(OrderPolicy)
  .query("orders", {
    filters: z.object({}), priority: (o) => (o.tier === "vip" ? 0 : 1),
    fetch: async () => ({ entities: [...orders.values()], cas: String(txRev) }),
  });
const ctx = { headers: {} };
const q1 = await app.invoke({ command: "orders", args: { filters: {} }, sync: { fields: ["status", "items"], budget: 75 } }, ctx);
const t1 = q1.frame.token;
console.log("B: Q1 token =", t1, "kind =", q1.frame.kind);
// unchanged poll still works (1-token `=`), proving since is honored
const qIdle = await app.invoke({ command: "orders", args: { filters: {} }, sync: { fields: ["status", "items"], budget: 75, since: t1 } }, ctx);
console.log("B: idle poll text =", JSON.stringify(qIdle.frame?.text));
// mutate upstream state directly (warehouse tablet), CAS rotates v1 -> v2
orders.get("ord-001").status = "shipped"; txRev++;
const q2 = await app.invoke({ command: "orders", args: { filters: {} }, sync: { fields: ["status", "items"], budget: 75, since: t1 } }, ctx);
console.log("B: delta poll text =", JSON.stringify(q2.frame?.text ?? q2));
check("sdk delta poll after upstream change emits full snapshot instead of `~` delta ops",
  q2.frame.kind === "snapshot" && q2.frame.text.includes("+ ord-001") && !q2.frame.text.includes("~ ord-001"));

process.exit(failed >= 2 ? 0 : 1);
EOF
bun repro.mjs
RC=$?
echo "repro exit: $RC (0 = reproduced)"
exit $RC
