#!/bin/bash
W=/tmp/qa-sessions/demo-qa/world-03
export XDG_CACHE_HOME=$W/xdg-cache XDG_STATE_HOME=$W/xdg-state DYFFR_QA_DB=$W/db DYFFR_QA_WORLD=$W TZ=UTC
SENT='123456789012345678901234567890'
RESP=$(echo "{\"jsonrpc\":\"2.0\",\"id\":$SENT,\"method\":\"tools/list\"}" | timeout 20 "$W/bin/shop" mcp 2>/dev/null)
echo "SENT id: $SENT"
echo "RESP: $(echo "$RESP" | head -c 120)"
GOT=$(printf '%s' "$RESP" | python3 -c 'import sys,json; print(json.loads(sys.stdin.read()).get("id"))')
echo "GOT id: $GOT"
if [ "$GOT" != "$SENT" ]; then
  echo "BUG REPRODUCED: id echo lost precision ($SENT -> $GOT)"
  exit 0
fi
echo "CLEAN: id echoed exactly"
exit 1
