#!/usr/bin/env bash
# Bug: --qty 0 / negative accepted with silent clamp despite documented positive-int schema
W=/tmp/qa-sessions/demo-qa/world-02
export XDG_CACHE_HOME=$W/xdg-cache XDG_STATE_HOME=$W/xdg-state DYFFR_QA_DB=$W/db DYFFR_QA_WORLD=$W TZ=UTC
S=$W/bin/shop
reset() { python3 - "$W" <<'PYEOF'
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
rm -rf $W/xdg-cache/shop/dyffr/intents $W/xdg-cache/shop/dyffr/states; : > $W/faults/active; }
reset
tok=$($S orders 2>/dev/null | head -1 | sed 's/^@//;s/~.*//')
out=$($S updateOrder --id ord-001 --add-sku sku-7 --qty -5 --if-state "$tok" --op-id op-qn 2>/dev/null); rc1=$?
q1=$(python3 -c "import json; print(json.load(open('$W/db/orders.json'))[0]['items'].get('sku-7',{}).get('qty'))")
echo "--qty -5: exit=$rc1 stored_qty=$q1 stdout=[$out]"
reset
tok=$($S orders 2>/dev/null | head -1 | sed 's/^@//;s/~.*//')
out=$($S updateOrder --id ord-001 --add-sku sku-7 --qty 0 --if-state "$tok" --op-id op-qz 2>/dev/null); rc2=$?
q2=$(python3 -c "import json; print(json.load(open('$W/db/orders.json'))[0]['items'].get('sku-7',{}).get('qty'))")
echo "--qty 0: exit=$rc2 stored_qty=$q2 stdout=[$out]"
if [ "$rc1" = "0" ] && [ "$rc2" = "0" ]; then
  echo "BUG REPRODUCED: non-positive qty accepted (documented schema: z.number().int().positive()), stored=$q1/$q2"
  exit 0
fi
echo "CLEAN: non-positive qty rejected"
exit 1
