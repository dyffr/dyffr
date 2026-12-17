#!/usr/bin/env bash
# Bug: exit-4 CAS_CONFLICT divergence frame ignores ViewSig window cut (full snapshot leak)
W=/tmp/qa-sessions/demo-qa/world-02
export XDG_CACHE_HOME=$W/xdg-cache XDG_STATE_HOME=$W/xdg-state DYFFR_QA_DB=$W/db DYFFR_QA_WORLD=$W TZ=UTC
S=$W/bin/shop
# reset
python3 - "$W" <<'PYEOF'
import json, sys
W = sys.argv[1]
d = json.load(open("/tmp/qa-sessions/demo-qa/orders.pristine.json"))
for o in d:
    if o["id"] == "ord-001":
        o["status"] = "pending"; o["updatedAt"] = "rev-1"; o["items"].pop("sku-7", None)
        o["ship"]["city"] = "NYC"; o["ship"]["note"] = "leave"; o["items"]["sku-9"]["qty"] = 1
json.dump(d, open(W + "/db/orders.json", "w"), indent=2)
open(W + "/db/backend-state.json", "w").write(json.dumps({"rev": 1, "ops": {}}))
PYEOF
rm -rf $W/xdg-cache/shop/dyffr/intents $W/xdg-cache/shop/dyffr/states; : > $W/faults/active

tok=$($S orders --budget 60 2>/dev/null | head -1 | sed 's/^@//')
echo "windowed token: $tok"
case "$tok" in *"cord-0"*) echo "OK: token has window cut";; *) echo "NO-CUT token"; exit 1;; esac
# upstream writer bumps rev + mutates ord-004 (beyond cut)
python3 - <<'PYEOF'
import json
W = "/tmp/qa-sessions/demo-qa/world-02"
d = json.load(open(W + "/db/orders.json"))
for o in d:
    if o["id"] == "ord-001": o["status"] = "shipped"
    if o["id"] == "ord-004": o["status"] = "canceled"
json.dump(d, open(W + "/db/orders.json", "w"), indent=2)
open(W + "/db/backend-state.json", "w").write(json.dumps({"rev": 2, "ops": {}}))
PYEOF
out=$($S updateOrder --id ord-001 --status canceled --if-state "$tok" --op-id op-dv1 2>/tmp/qa-dv.err); rc=$?
echo "exit=$rc"; echo "--- stdout frame (first 6 lines) ---"; echo "$out" | head -6
echo "--- stderr ---"; cat /tmp/qa-dv.err
[ "$rc" = "4" ] || { echo "expected exit 4"; exit 1; }
# bug condition: divergence frame leaks entities beyond the caller's cut
if echo "$out" | rg -q '^\+ (ord-003|ord-004|spam-01)\b'; then
  echo "BUG REPRODUCED: exit-4 divergence frame leaks entities beyond ViewSig cut (no window/ViewSig on frame header)"
  exit 0
fi
echo "CLEAN: divergence frame respected the window"
exit 1
