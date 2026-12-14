#!/bin/bash
W=/tmp/qa-sessions/demo-qa/world-03
export XDG_CACHE_HOME=$W/xdg-cache XDG_STATE_HOME=$W/xdg-state DYFFR_QA_DB=$W/db DYFFR_QA_WORLD=$W TZ=UTC
# mint a truncated-window token (budget 100 -> window cut covers only ord-001)
TOK=$(echo '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"orders","arguments":{"_sync":{"budget":100}}}}' \
  | timeout 20 "$W/bin/shop" mcp 2>/dev/null \
  | python3 -c 'import sys,json; print(json.loads(sys.stdin.read())["result"]["content"][0]["text"].splitlines()[0][1:])')
echo "TOK=$TOK"
case "$TOK" in
  *~*) echo "token has ViewSig window: OK";;
  *) echo "UNEXPECTED: no ViewSig on token"; exit 1;;
esac
# mutate an out-of-window target (ord-003)
RESP=$(echo "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"updateOrder\",\"arguments\":{\"id\":\"ord-003\",\"status\":\"packed\",\"_sync\":{\"if_state\":\"$TOK\",\"op_id\":\"op-guard-1\"}}}}" \
  | timeout 20 "$W/bin/shop" mcp 2>/dev/null)
echo "RESP: $RESP"
python3 - "$RESP" <<'PY'
import sys, json
o = json.loads(sys.argv[1])
r = o["result"]
assert r["isError"] is True, "expected isError true"
assert r.get("_meta", {}).get("outcome") == "CONFLICT", f"expected CONFLICT, got {r.get('_meta')}"
text = r["content"][0]["text"]
assert text.lstrip().startswith("{"), f"content is not a JSON error payload: {text[:80]!r}"
assert not text.startswith("@"), "content is a frame"
print("BUG REPRODUCED: outcome=CONFLICT (code 4) but content is a JSON error payload, not a divergence/latest frame (and §3 says guards have empty primary channel)")
sys.exit(0)
PY
[ $? -eq 0 ] && exit 0 || exit 1
