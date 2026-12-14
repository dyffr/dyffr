#!/usr/bin/env bash
# Bug: exit-5 GATE_TIMEOUT "Latest Observed Frame" ignores f<Fields> ViewSig mask
W=/tmp/qa-sessions/demo-qa/world-02
export XDG_CACHE_HOME=$W/xdg-cache XDG_STATE_HOME=$W/xdg-state DYFFR_QA_DB=$W/db DYFFR_QA_WORLD=$W TZ=UTC
S=$W/bin/shop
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

tok=$($S orders --fields customer,tier 2>/dev/null | head -1 | sed 's/^@//')
echo "masked token: $tok"
# sanity: masked write IS rejected on the plain mutation path
$S updateOrder --id ord-001 --status packed --if-state "$tok" --op-id op-san 2>/dev/null >/dev/null
san=$?
echo "plain masked-write exit=$san (expect 4 FIELD_MASKED)"
python3 - "$W" <<'PYEOF'
import json, sys
W = sys.argv[1]
d = json.load(open(W + "/db/orders.json"))
for o in d:
    if o["id"] == "ord-001": o["status"] = "pending"
json.dump(d, open(W + "/db/orders.json", "w"), indent=2)
open(W + "/db/backend-state.json", "w").write(json.dumps({"rev": 1, "ops": {}}))
PYEOF
rm -rf $W/xdg-cache/shop/dyffr/intents $W/xdg-cache/shop/dyffr/states
out=$($S updateOrder --id ord-001 --status packed --if-state "$tok" --op-id op-gm --until 'etaMin <= 0' --timeout 2s 2>/tmp/qa-gm.err); rc=$?
echo "gated exit=$rc"; echo "--- stdout frame ---"; echo "$out"; echo "--- stderr tail ---"; tail -1 /tmp/qa-gm.err
[ "$rc" = "5" ] || { echo "expected exit 5"; exit 1; }
if echo "$out" | rg -q 'ship=|items=|status="pending"'; then
  echo "BUG REPRODUCED: GATE_TIMEOUT latest-observed frame leaks fields masked by ViewSig $tok"
  exit 0
fi
echo "CLEAN: gate-timeout frame respected the field mask"
exit 1
