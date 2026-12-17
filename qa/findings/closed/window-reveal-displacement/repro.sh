#!/usr/bin/env bash
# BUG: window-reveal-displacement
# Entities newly entering the (priority,key) window must render as `> <key> <attrs>`
# ("Entities newly entering the window render as `> <key> <attrs>` (never `~`)" — P4;
# demo Turn 2: `> ord-004 status=... items=... etaMin=18`), and entities displaced out of
# the window render as `< <N>` counting exactly the displaced prior-slice entities
# (demo Turn 2: `< 1` for exactly one displaced entity).
# Actual: the revealed entity is emitted as a snapshot-style `+` line, and the displacement
# count is wrong (emits 2 when exactly 1 entity was displaced; emits 1/2/3 when 0 were).
#
# Exit 0 = bug reproduced; exit 1 = clean.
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
echo "baseline token : $T0   (window = ord-001, ord-002; cut cord-002)"

# Upstream: new vip entity ord-001z sorts into window position 2, displacing ord-002.
python3 - "$T/db/orders.json" <<'PY'
import json,sys
p=sys.argv[1]; d=json.load(open(p))
d.append({"id":"ord-001z","customer":"ann","tier":"vip","status":"pending",
 "ship":{"city":"BOS","zip":"02102"},"items":{"sku-3":{"sku":"sku-3","qty":1,"price":3}},
 "etaMin":11,"updatedAt":"2026-02-01T00:00:00.000Z","cardToken":"tok_ann","reqId":"req_ann"})
json.dump(d,open(p,'w'),indent=2)
PY
# Force a fresh backend revision so the poll performs a real fetch (rev 1 -> 2).
run updateOrder --id ord-004 --status pending --if-state "${T0%%~*}" --op-id qa-a-win-1 >/dev/null 2>&1

OUT=$(run orders --since "$T0" --fields status,ship,items --budget 75)
echo "--- delta poll (ord-001z enters window, ord-002 displaced) ---"
echo "$OUT"
echo "--- expected: '> ord-001z ...' reveal line and '< 1' ---"

if echo "$OUT" | grep -q '^> ord-001z '; then
  echo "reveal line OK"
else
  echo "BUG REPRODUCED: no '> ord-001z' reveal line (got '$(echo "$OUT" | sed -n 2p)')"
  exit 0
fi
if echo "$OUT" | grep -q '^< 1$'; then
  echo "CLEAN"; exit 1
fi
echo "BUG REPRODUCED: displacement count '$(echo "$OUT" | sed -n 's/^< //p')' != 1 (exactly ord-002 was displaced)"
exit 0
