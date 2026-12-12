#!/usr/bin/env bash
# BUG: window-delta-stale-upstream
# After an upstream entity change that does not go through the shop API (the only way to
# purge spam-*/change tier in this world: direct orders.json write), a `--since` delta poll
# returns a STALE frame: it echoes the OLD State in the delta header, emits NO transition
# for the changed entity, and prints a spurious `< N>` displacement line.
#
# Doc expectation (dyffr.architecture.md P4 "Conditional Sync" + demo Turn 2):
#   State = BLAKE3(pi_sync entities); changing status MUST rotate State and emit
#   `~ <key> /a/b: <old>→<new>`. Off-window deletions stay silent but still rotate State
#   (header-only delta with the NEW state).
# Actual: header echoes the since-token's State, transition missing, spurious `< 2>`.
#
# Exit 0 = bug reproduced; exit 1 = clean (spec-conformant output).
set -u
W=/tmp/qa-session/world
BIN=$W/bin/shop
T=$(mktemp -d /tmp/dyffr-qa-a.XXXXXX)
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/db" "$T/cache" "$T/state"
cat > "$T/db/orders.json" <<'JSON'
[
 {"id":"ord-001","customer":"alice","tier":"vip","status":"pending",
  "ship":{"city":"NYC","zip":"10001","note":"leave"},
  "items":{"sku-9":{"sku":"sku-9","qty":1,"price":50}},
  "etaMin":25,"updatedAt":"2026-01-01T00:00:00.000Z","cardToken":"tok_CANARY_99182","reqId":"req_a"},
 {"id":"ord-002","customer":"bob","tier":"std","status":"pending",
  "ship":{"city":"SF","zip":"94102","note":"gate"},
  "items":{"sku-4":{"sku":"sku-4","qty":2,"price":20}},
  "etaMin":40,"updatedAt":"2026-01-01T00:00:00.000Z","cardToken":"tok_bob_002","reqId":"req_b"},
 {"id":"ord-003","customer":"carl","tier":"std","status":"pending",
  "ship":{"city":"TX","zip":"73301","note":"dock"},
  "items":{"sku-8":{"sku":"sku-8","qty":1,"price":45}},
  "etaMin":35,"updatedAt":"2026-01-01T00:00:00.000Z","cardToken":"tok_carl_003","reqId":"req_c"},
 {"id":"ord-004","customer":"dana","tier":"std","status":"pending",
  "ship":{"city":"LA","zip":"90001","note":"desk"},
  "items":{"sku-2":{"sku":"sku-2","qty":1,"price":80}},
  "etaMin":18,"updatedAt":"2026-01-01T00:00:00.000Z","cardToken":"tok_dana_004","reqId":"req_d"}
]
JSON
echo '{"rev":1,"ops":{}}' > "$T/db/backend-state.json"

run() { env XDG_CACHE_HOME="$T/cache" XDG_STATE_HOME="$T/state" \
  DYFFR_QA_WORLD=$W DYFFR_QA_DB="$T/db" DYFFR_QA_ENDPOINTS=$W/endpoints.json "$BIN" "$@"; }

T0=$(run orders --fields status,ship,items --budget 75 | sed -n 's/^@\([^ ]*\)$/\1/p')
echo "baseline token : $T0"

# Upstream write (not through the API): ord-001 status pending -> packed
python3 - "$T/db/orders.json" <<'PY'
import json,sys
p=sys.argv[1]; d=json.load(open(p))
for o in d:
    if o['id']=='ord-001': o['status']='packed'
json.dump(d,open(p,'w'),indent=2)
PY

OUT=$(run orders --since "$T0" --fields status,ship,items --budget 75)
RC=$?
echo "--- actual delta poll ---"
echo "$OUT"
echo "exit=$RC"

# Spec-conformant output must contain the in-window transition line and a NEW State digest.
if echo "$OUT" | grep -q '~ ord-001 /status:'; then
  echo "CLEAN: transition emitted"; exit 1
fi
# The header State must differ from the since token's State (State MUST rotate).
H=$(echo "$OUT" | sed -n 's/^@\([^ ~]*\).*/\1/p')
SINCE_STATE=${T0#*/}
SINCE_STATE=${SINCE_STATE%%:*}
if [ -n "$H" ] && [ "$H" = "$SINCE_STATE" ]; then
  echo "BUG REPRODUCED: header echoes stale since-State '$H', no '~' transition for in-window change"
  exit 0
fi
if ! echo "$OUT" | grep -q '~ ord-001 /status:'; then
  echo "BUG REPRODUCED: in-window semantic change produced no '~ ord-001 /status:' transition"
  exit 0
fi
echo "CLEAN"; exit 1
