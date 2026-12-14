#!/usr/bin/env bash
# Bug: --add-sku "" inserts an unaddressable "" element into the items keyed map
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

tok=$($S orders 2>/dev/null | head -1 | sed 's/^@//;s/~.*//')
out=$($S updateOrder --id ord-001 --add-sku "" --qty 1 --if-state "$tok" --op-id op-es 2>/tmp/qa-es.err); rc=$?
echo "exit=$rc"; echo "stdout=[$out]"; echo "stderr=[$(cat /tmp/qa-es.err)]"
python3 - <<'PYEOF'
import json
W = "/tmp/qa-sessions/demo-qa/world-02"
d = json.load(open(W + "/db/orders.json"))
items = d[0]["items"]
print("ord-001 items keys:", list(items.keys()))
print("empty-key payload:", items.get("", None))
PYEOF
if [ "$rc" = "0" ] && python3 -c "
import json,sys
d=json.load(open('$W/db/orders.json'))
sys.exit(0 if '' in d[0]['items'] else 1)"; then
  echo "BUG REPRODUCED: empty-string sub-key persisted into keyed map (pointer /items/ emitted)"
  exit 0
fi
echo "CLEAN: empty addSku rejected or ignored"
exit 1
