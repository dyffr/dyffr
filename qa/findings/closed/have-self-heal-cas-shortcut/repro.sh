#!/usr/bin/env bash
# BUG: have-self-heal-cas-shortcut
# `--have <root>:<count>` is the caller's Merkle attestation over its reconstructed rendered
# slice. A mismatch (here dead0000:0 vs a non-empty server slice) must force an immediate
# Snapshot self-heal — demo Turn 6a shows `--have dead0000:0` right after transcript
# compaction yielding a full snapshot with all `+` entities.
# Actual: when the backend CAS still matches the `--since` token (no pending changes), the
# unchanged/NotModified short-circuit runs FIRST and the attestation is never verified:
# the caller receives a header-only delta (`@<State>:<CAS>~<ViewSig>,h1`) and its wiped
# entity map is never re-populated.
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

T0=$(run orders --fields status | sed -n 's/^@\([^ ]*\)$/\1/p')
echo "baseline token : $T0   (4 entities)"

# Caller transcript just compacted: it holds NOTHING. Its attestation is dead0000:0.
OUT=$(run orders --since "$T0" --have dead0000:0 --fields status)
echo "--- since + have dead0000:0 (mismatch, no backend change) ---"
echo "$OUT"

# Demo 6a requires a Snapshot (Scope/ header + all entities re-sent as `+` lines).
if echo "$OUT" | grep -q '^@.*/.*:' && echo "$OUT" | grep -q '^+ ord-001'; then
  echo "CLEAN: snapshot self-heal emitted"; exit 1
fi
echo "BUG REPRODUCED: --have mismatch ignored; caller got '$(echo "$OUT" | head -1)' with zero entities (entity map stays wiped)"
exit 0
