#!/usr/bin/env bash
# BUG: windowed-unchanged-hop-frame
# A windowed (--budget / cut-key) poll whose State and rendered slice are UNCHANGED but whose
# backend CAS rotated (volatile-only bump / no-op revision) must emit `=:<NewCAS>` (2 tokens)
# and must NOT increment Hop. (architecture P4 "Unchanged: ... never increments Hop;
# Rotated CAS -> =:<NewCAS>"; demo Turn 3 emits exactly `=:v3` under --budget 75.)
# Actual: emits a header-only DELTA frame `@<State>:<CAS>~<ViewSig>,h1` (Hop incremented!)
# plus a spurious `< N>` displacement line for a window that displaced nothing.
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
echo "baseline token : $T0"

# CAS rotation with zero semantic change: no-op mutation (ord-002 already pending) bumps rev only.
# ord-002 is strictly OFF-window (window = ord-001, ord-002 by (priority,key) -> wait: top-2 are
# ord-001 (vip) + ord-002 (std first key); use ord-004 to stay safely off-window.
run updateOrder --id ord-004 --status pending --if-state "${T0%%~*}" --op-id qa-a-noop-1 >/dev/null 2>&1

OUT=$(run orders --since "$T0" --fields status,ship,items --budget 75)
echo "--- CAS-rotated unchanged windowed poll ---"
echo "$OUT"

if echo "$OUT" | grep -q '^=:v'; then
  echo "CLEAN: rotated-CAS unchanged frame '=:<CAS>' emitted"; exit 1
fi
if echo "$OUT" | grep -q '^=$'; then
  REV=$(python3 -c "import json;print(json.load(open('$T/db/backend-state.json'))['rev'])")
  echo "BUG REPRODUCED: backend CAS rotated to v$REV but windowed poll emitted bare '=' (CAS rotation swallowed; expected '=:v$REV')"
  exit 0
fi
echo "BUG REPRODUCED: expected 2-token '=:v<N>', got '$(echo "$OUT" | head -1)' + '$(echo "$OUT" | sed -n 2p)' (hop incremented, spurious < N>)"
exit 0
