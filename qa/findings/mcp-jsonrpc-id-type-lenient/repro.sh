#!/usr/bin/env bash
# a3-mcp-jsonrpc-id-type-lenient repro — exit 0 = reproduced (leniency present), 1 = clean
set -u
WORLD="${QA_WORLD_DIR:-/tmp/qa-sessions/e2e-pub-mxmn4tt8/world}"
URL=$(node -e "console.log(require('$WORLD/endpoints.json').http_urls[0])")
# JSON-RPC 2.0 requires id to be String|Number|Null; object id must yield -32600 Invalid Request.
RESP=$(curl -sS -X POST "$URL" -H 'content-type: application/json' \
  -d '{"jsonrpc":"2.0","id":{"x":1},"method":"tools/list"}')
case "$RESP" in
  *'"error"'*) echo "CLEAN: object id rejected -> $RESP"; exit 1 ;;
  *'"result"'*|*'"tools"'*) echo "REPRODUCED: object-valued id accepted with success result"; exit 0 ;;
  *) echo "INCONCLUSIVE: $RESP"; exit 1 ;;
esac
