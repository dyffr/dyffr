#!/usr/bin/env bash
# Repro: jsonrpc:"1.0" tools/call is executed by shop MCP HTTP (version not validated).
# Exit 0 = bug reproduced.
set -u
A="${A:-http://127.0.0.1:40193/mcp}"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
curl -s -X POST "$A" -H 'content-type: application/json' -H 'accept: application/json' \
  -d '{"jsonrpc":"1.0","id":"repro-w1","method":"tools/call","params":{"name":"orders","arguments":{}}}' > "$T/r.json"
python3 - <<PY || exit 1
import json
d=json.load(open("$T/r.json"))
assert "error" not in d, "BUG NOT REPRODUCED: server rejected jsonrpc 1.0 with " + json.dumps(d.get("error"))
assert d["jsonrpc"]=="2.0" and d["id"]=="repro-w1" and d["result"]["isError"] is False, json.dumps(d)[:200]
print("BUG REPRODUCED: jsonrpc \"1.0\" tools/call executed; answered with 2.0 success envelope (no -32600)")
PY
