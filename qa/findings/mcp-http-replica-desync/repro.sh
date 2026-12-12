#!/bin/bash
# Bug: shop MCP HTTP replicas desync — writes via one replica are invisible to the other.
# Exit 0 = bug reproduced, 1 = clean/contended.
set -u
W=${W:-/tmp/qa-session/world}
A=http://127.0.0.1:47100/mcp
B=http://127.0.0.1:47101/mcp

call() { # $1=url $2=body -> stdout raw json
  curl -s -m 10 -X POST "$1" -H 'content-type: application/json' \
    -H 'accept: application/json, text/event-stream' -d "$2"
}
text_of() { # strip SSE wrapper, extract content text
  python3 -c '
import json,sys
raw=sys.stdin.read()
payload=raw.split("data: ",1)[1].split("\n")[0] if raw.startswith("data: ") else raw
d=json.loads(payload)
print(d["result"]["content"][0]["text"])'
}

# 1. write via replica B (47101)
RESP=$(call "$B" '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"updateOrder","arguments":{"id":"ord-004","status":"shipped","_sync":{"op_id":"qa-d-desync-repro"}}}}')
ST=$(echo "$RESP" | text_of | head -1)
echo "write via B -> $ST"

# 2. confirm landed on B
R_B=$(call "$B" '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"orders","arguments":{"_sync":{"budget":10000}}}}' | text_of)
echo "read via B -> $(echo "$R_B" | head -1)"
B_STATUS=$(echo "$R_B" | grep '^+ ord-004 ' | grep -o 'status="[a-z]*"')
if [ "$B_STATUS" != 'status="shipped"' ]; then
  echo "world contended (B shows $B_STATUS); rerun on quiet world" >&2; exit 1
fi

# 3. cold read via replica A (47100) — twice
sleep 0.3
R_A1=$(call "$A" '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"orders","arguments":{"_sync":{"budget":10000}}}}' | text_of)
sleep 0.5
R_A2=$(call "$A" '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"orders","arguments":{"_sync":{"budget":10000}}}}' | text_of)
echo "read via A #1 -> $(echo "$R_A1" | head -1)"
echo "read via A #2 -> $(echo "$R_A2" | head -1)"
A_STATUS=$(echo "$R_A2" | grep '^+ ord-004 ' | grep -o 'status="[a-z]*"')

if [ "$A_STATUS" != 'status="shipped"' ]; then
  echo "BUG REPRODUCED: replica A serves stale state ($A_STATUS) after committed write on B"
  exit 0
fi
echo "clean: replica A sees B's committed write"
exit 1
