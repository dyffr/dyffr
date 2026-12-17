#!/usr/bin/env bash
# REPRO: df-mcp-uncaught-driver-store-500
# serveMcp returns HTTP 500 + Bun HTML error page when driver fetch / store adapters throw,
# instead of a structured JSON-RPC ERROR outcome.
# Exit 0 = reproduced (bug present). Run from clean state.
set -u
SESSION=/home/z/my-project/qa-sessions/sdk-02-e2e-distributed-store-failover
W="$SESSION/agents/02/work"
cd "$W"
set -a; source "$SESSION/agents/02/env.sh"; set +a

FAIL=0
die() { echo "NOT-REPRODUCED: $1"; exit 1; }

# 1) clean launch of ephemeral backends + 2 disjoint-XDG pods
bash scripts/launch.sh >/dev/null 2>&1 || die "launch failed"
sleep 0.5
PA=http://127.0.0.1:7901/mcp
PB=http://127.0.0.1:7902/mcp

# sanity: normal read works before the fault
CODE=$(curl -sS -o /tmp/df500-a.json -w "%{http_code}" -m 25 -X POST "$PA" \
  -H 'content-type: application/json' -H 'accept: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"orders","arguments":{"_sync":{"fields":["status"]}}}}')
[ "$CODE" = "200" ] || die "baseline read failed (HTTP $CODE) — world not clean"

# 2) TRIGGER 1: driver fetch throws (entity backend 503)
curl -sS -X POST http://127.0.0.1:7811/qa-fail -d 'err' >/dev/null
CODE=$(curl -sS -o /tmp/df500-1.html -w "%{http_code}" -m 25 -X POST "$PA" \
  -H 'content-type: application/json' -H 'accept: application/json' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"orders","arguments":{"_sync":{"fields":["status"]}}}}')
echo "trigger1 (driver fetch throw): HTTP $CODE"
[ "$CODE" = "500" ] || die "expected HTTP 500 for driver-fetch throw, got $CODE"
rg -qi '<!doctype html>' /tmp/df500-1.html || die "expected Bun HTML error page in body"
! rg -qi 'jsonrpc' /tmp/df500-1.html || die "body unexpectedly contained a JSON-RPC envelope"
grep -q 'backend list failed: 503' logs/podA.stderr || die "expected uncaught driver exception in pod stderr"
echo "  -> no JSON-RPC response, uncaught exception confirmed (driver fetch)"

# 3) TRIGGER 2: store adapter throws (store-redis via RESP error injection)
curl -sS -X POST http://127.0.0.1:7811/qa-fail -d 'none' >/dev/null
timeout 15 bun -e 'const c=new Bun.RedisClient("redis://127.0.0.1:6391"); await c.send("QA_FAIL",["err"]); process.exit(0);' >/dev/null
sleep 0.3
CODE=$(curl -sS -o /tmp/df500-2.html -w "%{http_code}" -m 30 -X POST "$PB" \
  -H 'content-type: application/json' -H 'accept: application/json' \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"orders","arguments":{"_sync":{"fields":["status"]}}}}')
echo "trigger2 (store-redis throw): HTTP $CODE"
[ "$CODE" = "500" ] || die "expected HTTP 500 for store-redis throw, got $CODE"
rg -qi '<!doctype html>' /tmp/df500-2.html || die "expected Bun HTML error page in body (store-redis path)"
echo "  -> no JSON-RPC response, uncaught exception confirmed (store-redis adapter)"

# 4) TRIGGER 3: store-s3 adapter throws (kill S3 server; fresh redis L1 miss forces L2 touch)
timeout 15 bun -e 'const c=new Bun.RedisClient("redis://127.0.0.1:6391"); await c.send("QA_FAIL",["none"]); process.exit(0);' >/dev/null
pkill -f 'backends/s3-server.ts' 2>/dev/null; sleep 0.4
# force a fresh scope so composite getScopeMeta misses redis and touches s3
bun -e 'const fs=require("fs");' >/dev/null 2>&1
curl -sS -X POST http://127.0.0.1:7811/reset >/dev/null   # new CAS -> fresh state key
CODE=$(curl -sS -o /tmp/df500-3.html -w "%{http_code}" -m 30 -X POST "$PA" \
  -H 'content-type: application/json' -H 'accept: application/json' \
  -d '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"orders","arguments":{"_sync":{"fields":["status"]}}}}')
echo "trigger3 (store-s3 throw): HTTP $CODE"
if [ "$CODE" = "500" ]; then
  rg -qi '<!doctype html>' /tmp/df500-3.html && echo "  -> no JSON-RPC response, uncaught exception confirmed (store-s3 adapter)"
else
  echo "  (s3 path served from redis L1 this round — trigger 3 informational only)"
fi

echo "REPRODUCED: serveMcp emits HTTP 500 + HTML error page (no JSON-RPC envelope) for driver/store exceptions"
exit 0
