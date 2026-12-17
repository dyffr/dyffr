#!/bin/bash
# Bug: stateful-sqlite has no persistence — committed mutations are lost and stale-CAS
# tokens (v1) are accepted on every fresh invocation. Exit 0 = bug reproduced, 1 = clean.
set -u
W=${W:-/tmp/qa-session/world}
BIN=${BIN:-$W/bin/stateful-sqlite}
TMP=$(mktemp -d)
mkdir -p "$TMP/cache" "$TMP/state"

run() {
  env XDG_CACHE_HOME="$TMP/cache" XDG_STATE_HOME="$TMP/state" \
      DYFFR_QA_WORLD="$W" DYFFR_QA_DB="$W/db" DYFFR_QA_ENDPOINTS="$W/endpoints.json" \
      "$BIN" "$@"
}

TOK='oS0XYML7/YEfNgY-l:v1'   # seed-scope token (state digest YEfNgY-l at CAS v1)

# 1. fresh baseline must show seed
BASE=$(run tasks 2>/dev/null | head -1)
echo "baseline: $BASE"

# 2. commit task-1 with the seed token (valid at this moment)
OUT=$(run completeTask --id task-1 --if-state "$TOK" 2>/dev/null); RC=$?
echo "commit task-1: exit=$RC frame=$(echo "$OUT" | head -1)"
[ $RC -ne 0 ] && { echo "world contended: commit rejected"; exit 1; }

# 3. fresh invocation: is the commit visible?
AFTER=$(run tasks 2>/dev/null)
echo "after (fresh proc): $(echo "$AFTER" | head -1)"
LOST=$(echo "$AFTER" | grep -q '^+ task-1 state="open"' && echo yes || echo no)

# 4. stale-token OCC bypass: seed token is now stale by design, retry another mutation
OUT2=$(run completeTask --id task-2 --if-state "$TOK" 2>/dev/null); RC2=$?
echo "stale-token retry task-2: exit=$RC2 frame=$(echo "$OUT2" | head -1)"

if [ "$LOST" = yes ]; then
  echo "BUG REPRODUCED: committed mutation lost (task-1 open again in fresh invocation)"
  [ $RC2 -eq 0 ] && echo "BUG REPRODUCED: stale CAS v1 token accepted for a second mutation (no CAS_CONFLICT)"
  exit 0
fi
if [ $RC2 -eq 0 ]; then
  echo "BUG REPRODUCED: stale CAS v1 token accepted across invocations (OCC bypass)"
  exit 0
fi
echo "clean: state persisted and stale token rejected (exit $RC2)"
exit 1
