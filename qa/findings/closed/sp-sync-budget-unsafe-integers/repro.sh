#!/usr/bin/env bash
# Repro: _sync.budget accepts >2^53 integers and 1e308 (non-JSON-safe) values; only negatives rejected.
# Exit 0 = bug reproduced.
set -u
A="${A:-http://127.0.0.1:40193/mcp}"
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
for B in 1152921504606847000 1e308; do
  curl -s -X POST "$A" -H 'content-type: application/json' -H 'accept: application/json' \
    -d '{"jsonrpc":"2.0","id":"repro-b","method":"tools/call","params":{"name":"orders","arguments":{"_sync":{"budget":'"$B"'}}}}' > "$T/b.json"
  python3 - "$B" <<PY || exit 1
import json,sys
d=json.load(open("$T/b.json")); r=d["result"]
assert r["isError"] is False, "BUG NOT REPRODUCED: budget %s rejected: %s" % (sys.argv[1], json.dumps(r.get("content",[{}])[0].get("text",""))[:200])
print("BUG REPRODUCED: _sync.budget=%s accepted (isError=false)" % sys.argv[1])
PY
done
# contrast: negative budget IS rejected (validator exists, just incomplete)
curl -s -X POST "$A" -H 'content-type: application/json' -H 'accept: application/json' \
  -d '{"jsonrpc":"2.0","id":"repro-bn","method":"tools/call","params":{"name":"orders","arguments":{"_sync":{"budget":-5}}}}' > "$T/bn.json"
python3 - <<PY
import json
d=json.load(open("$T/bn.json")); r=d["result"]
assert r["isError"] is True and "INVALID_SYNC_ARG" in r["content"][0]["text"]
print("contrast OK: budget=-5 rejected with INVALID_SYNC_ARG")
PY
