#!/bin/bash
W=/tmp/qa-sessions/demo-qa/world-03
export XDG_CACHE_HOME=$W/xdg-cache XDG_STATE_HOME=$W/xdg-state DYFFR_QA_DB=$W/db DYFFR_QA_WORLD=$W TZ=UTC
REQ='{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"orders","arguments":{"_sync":{"__proto__":{"polluted":true}}}}}'
# independent validity check: this line IS valid JSON
printf '%s' "$REQ" | python3 -c 'import sys,json; json.loads(sys.stdin.read()); print("premise: input is valid JSON: OK")' || exit 1
RESP=$(echo "$REQ" | timeout 20 "$W/bin/shop" mcp 2>/dev/null)
echo "GOT: $RESP"
CODE=$(printf '%s' "$RESP" | python3 -c 'import sys,json; o=json.loads(sys.stdin.read()); print(o.get("error",{}).get("code"), o.get("id"))' 2>/dev/null)
if [ "$CODE" = "-32700 None" ]; then
  echo "BUG REPRODUCED: valid JSON with __proto__ key answered as Parse error with id null"
  exit 0
fi
echo "CLEAN: request handled properly"
exit 1
