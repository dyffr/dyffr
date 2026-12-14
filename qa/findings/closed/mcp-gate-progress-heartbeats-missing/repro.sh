#!/bin/bash
# Bug: MCP gate polling never emits notifications/progress heartbeats.
# Spawns its own stdio `shop mcp` (isolated XDG dirs). Exit 0 = bug reproduced, 1 = clean.
set -u
W=${W:-/tmp/qa-session/world}
BIN=${BIN:-$W/bin/shop}
TMP=$(mktemp -d)
mkdir -p "$TMP/cache" "$TMP/state"

cat > "$TMP/in.json" <<'EOF'
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"qa-d","version":"1"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"updateOrder","arguments":{"id":"ord-002","status":"shipped","_sync":{"until":"etaMin <= 0","timeout":"4s","op_id":"qa-d-hb-repro"}}},"_meta":{"progressToken":"qa-hb-1"}}
EOF

env XDG_CACHE_HOME="$TMP/cache" XDG_STATE_HOME="$TMP/state" \
    DYFFR_QA_WORLD="$W" DYFFR_QA_DB="$W/db" DYFFR_QA_ENDPOINTS="$W/endpoints.json" \
    "$BIN" mcp < "$TMP/in.json" > "$TMP/out.txt" 2> "$TMP/err.txt"

if grep -q '"outcome":"GATE_TIMEOUT"' "$TMP/out.txt"; then
  N=$(grep -c 'notifications/progress' "$TMP/out.txt" || true)
  echo "gate polled (GATE_TIMEOUT result present); notifications/progress lines on stdout: $N"
  if [ "$N" -eq 0 ]; then
    echo "BUG REPRODUCED: zero gate heartbeats emitted despite _meta.progressToken"
    exit 0
  fi
  echo "clean: heartbeats delivered"; exit 1
else
  echo "world contended: gated call did not end in GATE_TIMEOUT" >&2
  cat "$TMP/out.txt" >&2
  exit 1
fi
