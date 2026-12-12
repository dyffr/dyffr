#!/usr/bin/env bash
# Repro: MCP HTTP op_id replay with different args returns cached frame + exit 0 (no OP_ID_CONFLICT).
# Exit 0 = bug reproduced. Uses only the live world HTTP replica.
set -u
W=/home/z/my-project/qa-sessions/sdk-03-sdk-consumer-pipeline-abuse/world
A=http://127.0.0.1:40193/mcp
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
OP="REPRO-$(date +%s)-$RANDOM"

call() { curl -s -X POST "$A" -H 'content-type: application/json' -H 'accept: application/json' -d "$2" > "$T/$1.json"; }
status() { python3 -c "
import json
o=json.load(open('$W/db/orders.json'))
print(dict((x['id'],x['status']) for x in o if x['id'] in ('$1','$2'))['$1'])"; }

# 0. restore both entities to pending (clean state for this repro)
for e in spam-07 spam-08; do
  curl -s -X POST "$A" -H 'content-type: application/json' -H 'accept: application/json' \
    -d '{"jsonrpc":"2.0","id":"rst","method":"tools/call","params":{"name":"updateOrder","arguments":{"id":"'"$e"'","status":"pending","_sync":{"op_id":"rst-'"$e"'-'"$OP"'"}}}}' > /dev/null
done

# 1. commit op_id OP: spam-07 -> packed
call r1 '{"jsonrpc":"2.0","id":"r1","method":"tools/call","params":{"name":"updateOrder","arguments":{"id":"spam-07","status":"packed","_sync":{"op_id":"'"$OP"'"}}}}'
python3 - <<PY || exit 2
import json,sys
d=json.load(open("$T/r1.json")); r=d["result"]
assert r["isError"] is False, "step 1 should commit: " + json.dumps(r)[:300]
print("step1 committed op_id=$OP (spam-07->packed), isError=false")
PY

# 2. replay SAME op_id with DIFFERENT args: spam-08 -> canceled
call r2 '{"jsonrpc":"2.0","id":"r2","method":"tools/call","params":{"name":"updateOrder","arguments":{"id":"spam-08","status":"canceled","_sync":{"op_id":"'"$OP"'"}}}}'
python3 - <<PY || exit 2
import json
d=json.load(open("$T/r2.json")); r=d["result"]
assert r["isError"] is False, "BUG NOT REPRODUCED: replay rejected with " + json.dumps(r.get("_meta",{}))[:200]
print("step2 replay (different args, same op_id) answered isError=false")
PY

S8=$(status spam-08 spam-07)
S7=$(python3 -c "
import json
o=json.load(open('$W/db/orders.json'))
print(dict((x['id'],x['status']) for x in o if x['id']=='spam-07')['spam-07'])")

# 3. assert the second intent was NOT executed and success was reported anyway
if [ "$S8" != "canceled" ]; then
  echo "BUG REPRODUCED: op_id '$OP' replay with different args returned exit 0 + cached frame; spam-08 unchanged ($S8), spam-07=$S7"
  # cleanup: restore spam-07
  curl -s -X POST "$A" -H 'content-type: application/json' -H 'accept: application/json' \
    -d '{"jsonrpc":"2.0","id":"rst2","method":"tools/call","params":{"name":"updateOrder","arguments":{"id":"spam-07","status":"pending","_sync":{"op_id":"rst2-'"$OP"'"}}}}' > /dev/null
  exit 0
fi
echo "BUG NOT REPRODUCED: spam-08 was actually mutated ($S8)"
exit 1
