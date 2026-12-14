#!/usr/bin/env bash
# hb-sqlite-mcp-http-silent-noop: the stateful-sqlite binary ignores `mcp --http --port N`
# (serves stdio MCP only, never binds the port) and exits 0 silently when stdin EOFs.
# Exits 0 when the bug is reproduced.
set -u
W="${QA_WORLD_DIR:-/home/z/my-project/qa-sessions/sdk-01-tarball-consumer-abuse/world}"
BIN="$W/bin/stateful-sqlite"
[ -x "$BIN" ] || { echo "no stateful-sqlite binary at $BIN (run qa session setup)"; exit 2; }

env_use() {
  env -i PATH=/usr/local/bin:/usr/bin:/bin HOME="$W" TERM=dumb \
    XDG_CACHE_HOME="$W/xdg-cache-sqlite" XDG_STATE_HOME="$W/xdg-state" \
    DYFFR_QA_WORLD="$W" DYFFR_QA_DB="$W/db" DYFFR_QA_ENDPOINTS="$W/endpoints.json" \
    TZ=UTC DYFFR_QA_LOG="$W/mcp-trace.jsonl" "$@"
}

PORT=$(python3 -c 'import socket;s=socket.socket();s.bind(("127.0.0.1",0));print(s.getsockname()[1]);s.close()')

# 1) stdin EOF (like Bun.spawn stdin:"ignore"): binary exits 0 silently, no listening line
out=$(env_use "$BIN" mcp --http --port "$PORT" 2>&1 < /dev/null)
rc=$?
echo "[1] stdin=/dev/null: rc=$rc out='${out}'"
[ $rc -ne 0 ] && { echo "NOT REPRODUCED: expected silent exit 0"; exit 1; }

# 2) held-open pipe: stays alive but the port NEVER binds
(sleep 10 | env_use "$BIN" mcp --http --port "$PORT" > /dev/null 2>&1) &
bg=$!
sleep 2
code=$(curl -s -m 2 -o /dev/null -w "%{http_code}" -X POST "http://127.0.0.1:$PORT/mcp" \
  -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"t","version":"0"}}}' 2>/dev/null)
kill $bg 2>/dev/null; pkill -f "mcp --http --port $PORT" 2>/dev/null
echo "[2] held-open pipe: HTTP probe = $code (000 = port never bound)"
if [ "$code" = "000" ]; then
  echo "BUG REPRODUCED: stateful-sqlite mcp --http never serves HTTP; exits 0 silently on stdin EOF"
  exit 0
fi
echo "NOT REPRODUCED: HTTP server responded"
exit 1
