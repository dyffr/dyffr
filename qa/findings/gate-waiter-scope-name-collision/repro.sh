#!/bin/bash
# gate-waiter-scope-name-collision
# Spec: docs/dyffr.architecture.md:176 — gate concurrency is capped at
# MaxConcurrentWaiters (default 8) *per UID/scope*; excess waiters fail fast.
# Observed: the waiter slot key is scope.replace(/[^A-Za-z0-9_-]/g, "_"), so
# distinct scopes ("orders/eu", "orders_eu", "orders*eu") collapse onto the SAME
# 8 lock files -> a caller on an unrelated scope fails WAITER_LIMIT_EXCEEDED
# although its own scope has zero waiters.
# exit 0 = reproduced (cross-scope collision); exit 1 = clean; exit 2 = harness failure.
set -uo pipefail
REPO=/home/z/my-project/dyffr-qa
WORK=/tmp/qa2d-repro-waiters
rm -rf "$WORK"; mkdir -p "$WORK/tgzs" "$WORK/app"

cd "$REPO/packages" || exit 2
for p in contracts viewsig codec merkle store store-redis store-s3 wal gate cli mcp sdk; do
  (cd "$p" && bun pm pack >/dev/null 2>&1)
  cp "$p/dyffr-$p-1.0.0.tgz" "$WORK/tgzs/" || { echo "pack failed: $p"; exit 2; }
done

cat > "$WORK/app/package.json" <<EOF
{
  "name": "repro-waiters", "version": "1.0.0", "type": "module",
  "dependencies": {
    "@dyffr/sdk": "file:$WORK/tgzs/dyffr-sdk-1.0.0.tgz",
    "@dyffr/gate": "file:$WORK/tgzs/dyffr-gate-1.0.0.tgz"
  },
  "overrides": {
    "@dyffr/sdk": "file:$WORK/tgzs/dyffr-sdk-1.0.0.tgz",
    "@dyffr/gate": "file:$WORK/tgzs/dyffr-gate-1.0.0.tgz",
    "@dyffr/store": "file:$WORK/tgzs/dyffr-store-1.0.0.tgz",
    "@dyffr/wal": "file:$WORK/tgzs/dyffr-wal-1.0.0.tgz",
    "@dyffr/contracts": "file:$WORK/tgzs/dyffr-contracts-1.0.0.tgz",
    "@dyffr/codec": "file:$WORK/tgzs/dyffr-codec-1.0.0.tgz",
    "@dyffr/viewsig": "file:$WORK/tgzs/dyffr-viewsig-1.0.0.tgz",
    "@dyffr/merkle": "file:$WORK/tgzs/dyffr-merkle-1.0.0.tgz",
    "@dyffr/cli": "file:$WORK/tgzs/dyffr-cli-1.0.0.tgz",
    "@dyffr/mcp": "file:$WORK/tgzs/dyffr-mcp-1.0.0.tgz",
    "@dyffr/store-redis": "file:$WORK/tgzs/dyffr-store-redis-1.0.0.tgz",
    "@dyffr/store-s3": "file:$WORK/tgzs/dyffr-store-s3-1.0.0.tgz"
  }
}
EOF

cat > "$WORK/app/waiter.ts" <<'EOF'
import { dyffr } from "@dyffr/sdk";
import { waitForGate } from "@dyffr/gate";

const OrderPolicy = dyffr.bind("Order", {
  key: "id",
  identity: ["customer", "tier"],
  volatile: ["etaMin", "updatedAt"],
  secret: ["cardToken"],
  noise: ["reqId"],
});
const crypto = { hmac: (v: string) => "hmac:x" };
const entity = { id: "ord-001", customer: "alice", tier: "vip", status: "pending", qty: 1, etaMin: 99, updatedAt: "z", reqId: "r", cardToken: "s" };

const scope = process.argv[2]!;
const tag = process.argv[3]!;
const t0 = Date.now();
try {
  // etaMin=99 so 'etaMin <= 5' never satisfies: holders keep their slot for the
  // whole 4s window; any acquired probe slot would also time out at exit 5.
  const res = await waitForGate({
    scope,
    expr: "etaMin <= 5",
    timeoutMs: 4000,
    policy: OrderPolicy,
    crypto,
    poll: async () => ({ entities: [entity], cas: "1" }),
  });
  console.log(`${tag}: GATE_TIMEOUT elapsed=${Date.now() - t0}ms`);
  process.exit(5);
} catch (err) {
  const e = err as { code?: string };
  console.log(`${tag}: ERROR code=${e.code} elapsed=${Date.now() - t0}ms`);
  process.exit(1);
}
EOF

cd "$WORK/app" && npm install --offline >/dev/null 2>&1 || { echo "npm install failed"; exit 2; }

# 1. saturate all 8 waiter slots of scope "orders/eu"
for i in 1 2 3 4 5 6 7 8; do
  bun waiter.ts "orders/eu" "holder-eu-$i" >/dev/null 2>&1 &
done
sleep 1

# 2. probe a DIFFERENT scope whose name sanitizes to the same slot key
COLL_OUT=$(bun waiter.ts "orders_eu" "colliding-scope-probe" 2>/dev/null)
COLL_EXIT=$?
echo "$COLL_OUT"

# 3. control: a scope with an independent slot key must proceed (gate timeout, exit 5)
CTRL_OUT=$(bun waiter.ts "orders" "distinct-scope-control" 2>/dev/null)
CTRL_EXIT=$?
echo "$CTRL_OUT"

wait 2>/dev/null

if [ "$COLL_EXIT" = "1" ] && echo "$COLL_OUT" | grep -q "WAITER_LIMIT_EXCEEDED" \
   && [ "$CTRL_EXIT" = "5" ] && echo "$CTRL_OUT" | grep -q "GATE_TIMEOUT"; then
  echo "REPRODUCED: distinct scope 'orders_eu' failed WAITER_LIMIT_EXCEEDED while unrelated scope 'orders' proceeded"
  exit 0
fi
echo "CLEAN"
exit 1
