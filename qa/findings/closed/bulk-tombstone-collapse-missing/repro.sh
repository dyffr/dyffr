#!/usr/bin/env bash
# BUG: bulk-tombstone-collapse-missing
# Purging >= 16 entities sharing a prefix with ZERO survivors must collapse tombstones to
# `- <prefix>* (<N>)` (P2 "Bulk Collapse"; demo Turn 6d: `- spam-* (16)` on unwindowed baseline).
# Actual: no collapse — the engine promotes to a FULL SNAPSHOT, re-sending every surviving
# entity instead of a single collapsed tombstone line. With collapse implemented the delta
# (~1 line) is far below the 0.7x promotion threshold, so a full snapshot here proves the
# collapse path never runs.
#
# Exit 0 = bug reproduced; exit 1 = clean.
set -u
W=/tmp/qa-session/world
BIN=$W/bin/shop
T=$(mktemp -d /tmp/dyffr-qa-a.XXXXXX)
trap 'rm -rf "$T"' EXIT
mkdir -p "$T/db" "$T/cache" "$T/state"
{
python3 - <<'PY'
import json
ords=[]
base={"ship":{"city":"X","zip":"00000"},"items":{"sku-1":{"sku":"sku-1","qty":1,"price":1}},
      "etaMin":10,"updatedAt":"2026-01-01T00:00:00.000Z","reqId":"r"}
for i in range(1,5):
    ords.append({"id":f"ord-{i:03d}","customer":f"c{i}","tier":"vip" if i==1 else "std",
      "status":"pending","ship":{"city":"X","zip":"00000"},
      "items":{"sku-1":{"sku":"sku-1","qty":1,"price":1}},
      "etaMin":10,"updatedAt":"2026-01-01T00:00:00.000Z","cardToken":f"tok_{i:03d}","reqId":"r"})
for i in range(1,17):
    ords.append({"id":f"spam-{i:02d}","customer":f"spammer-{i:02d}","tier":"std","status":"pending",
      "ship":{"city":"ORD","zip":"60601","note":"bulk"},
      "items":{"sku-1":{"sku":"sku-1","qty":1,"price":5}},
      "etaMin":99,"updatedAt":"2026-01-01T00:00:00.000Z","cardToken":f"tok_spam_{i:03d}","reqId":f"rs{i}"})
print(json.dumps(ords))
PY
} > "$T/db/orders.json"
echo '{"rev":1,"ops":{}}' > "$T/db/backend-state.json"

run() { env XDG_CACHE_HOME="$T/cache" XDG_STATE_HOME="$T/state" \
  DYFFR_QA_WORLD=$W DYFFR_QA_DB="$T/db" DYFFR_QA_ENDPOINTS=$W/endpoints.json "$BIN" "$@"; }

T0=$(run orders --fields status | sed -n 's/^@\([^ ]*\)$/\1/p')
echo "baseline token : $T0   (unwindowed, 20 entities incl spam-01..spam-16)"

# Upstream: purge all 16 spam-* (zero survivors), then bump rev via no-op API mutation.
python3 - "$T/db/orders.json" <<'PY'
import json,sys
p=sys.argv[1]; d=json.load(open(p))
d[:] = [o for o in d if not o['id'].startswith('spam-')]
json.dump(d,open(p,'w'),indent=2)
PY
run updateOrder --id ord-001 --status pending --if-state "${T0%%~*}" --op-id qa-a-bulk-1 >/dev/null 2>&1

OUT=$(run orders --since "$T0" --fields status)
echo "--- delta poll (16 spam purged, 0 survivors) ---"
echo "$OUT" | head -12
echo "..."

if echo "$OUT" | grep -q -- '- spam-\* (16)'; then
  echo "CLEAN: bulk collapse '- spam-* (16)' emitted"; exit 1
fi
if echo "$OUT" | grep -q '^+ '; then
  echo "BUG REPRODUCED: full snapshot re-sent instead of '- spam-* (16)' collapsed tombstone"
  exit 0
fi
echo "BUG REPRODUCED: no '- spam-* (16)' collapse line in delta"
exit 0
