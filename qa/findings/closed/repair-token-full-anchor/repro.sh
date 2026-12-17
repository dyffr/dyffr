#!/usr/bin/env bash
# BUG: repair-token-full-anchor
# `--repair <prefix>` emits a scoped subtree snapshot "under the full `<Scope>/<State>:<CAS>`
# header **without setting a full-slice anchor**" (architecture P4 "Field Widening & Subtree
# Repair" and Wire Framing section: "callers must retain `--have` verification across
# subsequent `--since` reads").
# Actual: reusing the repair output token as a `--since` baseline makes the engine treat the
# caller as holding the ENTIRE entity set: an unchanged poll returns a header-only delta
# ("you're in sync") even though the caller only ever received the repaired subtree.
# A caller that recovered via --repair silently believes it is in sync while missing every
# entity outside the repaired prefix.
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

OUT=$(run orders --repair ord-001 --fields status)
T1=$(echo "$OUT" | sed -n 's/^@\([^ ]*\)$/\1/p')
echo "--- repair ord-001 ---"
echo "$OUT"
echo "repair token : $T1   (caller now holds ONLY ord-001)"

OUT2=$(run orders --since "$T1" --fields status)
echo "--- subsequent --since with repair token (caller holds 1 of 4 entities) ---"
echo "$OUT2"

if echo "$OUT2" | grep -q '^+ ord-00'; then
  echo "CLEAN: non-repaired entities re-sent as delta/snapshot additions"; exit 1
fi
if [ "$(echo "$OUT2" | grep -c '^+ ')" -eq 0 ]; then
  echo "BUG REPRODUCED: engine asserts 'in sync' (header-only '$(echo "$OUT2" | head -1)') although caller holds 1 of 4 entities -- full-slice anchor was set by --repair"
  exit 0
fi
echo "UNCLEAR"; exit 1
