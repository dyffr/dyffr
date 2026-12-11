#!/usr/bin/env bash
set -euo pipefail
REPRO_ROOT="${REPRO_ROOT:-$(mktemp -d /tmp/qa-repro-XXXXXX)}"
WORLD_DIR="$REPRO_ROOT/world"
export XDG_CACHE_HOME="$WORLD_DIR/xdg-cache"
export XDG_STATE_HOME="$WORLD_DIR/xdg-state"
export DYFFR_QA_WORLD="$WORLD_DIR"
export DYFFR_QA_DB="$WORLD_DIR/db"
export DYFFR_QA_ENDPOINTS="$WORLD_DIR/endpoints.json"
export TZ="UTC"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$WORLD_DIR"
cp -R "$SCRIPT_DIR/world-snapshot/"* "$WORLD_DIR/"
run_pty() { if [ "$(uname -s)" = "Darwin" ]; then script -q /dev/null "$@"; else script -q -e -c "$*" /dev/null; fi; }
for s in 01 02 03 04; do mkdir -p "$REPRO_ROOT/work/$s"; [ -d "$SCRIPT_DIR/work-snapshot/$s" ] && cp -R "$SCRIPT_DIR/work-snapshot/$s/"* "$REPRO_ROOT/work/$s/" || true; done
(cd "$REPRO_ROOT/work/03" && "$WORLD_DIR"/bin/stateful-sqlite 'tasks' '--repair' 'spam-*') > /tmp/qa-repro-out-0 2> /tmp/qa-repro-err-0 || true
(cd "$REPRO_ROOT/work/01" && "$WORLD_DIR"/bin/stateful-sqlite 'tasks') > /tmp/qa-repro-out-1 2> /tmp/qa-repro-err-1 || true
(cd "$REPRO_ROOT/work/03" && "$WORLD_DIR"/bin/stateful-sqlite 'tasks' '--op-id' 'op-x') > /tmp/qa-repro-out-2 2> /tmp/qa-repro-err-2 || true
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/stateful-sqlite 'completeTask' '--id' 'task-1' '--if-state' 'oS0XYML7/YEfNgY-l:v1' '--allow-racy-cas') > /tmp/qa-repro-out-3 2> /tmp/qa-repro-err-3 || true
(cd "$REPRO_ROOT/work/03" && "$WORLD_DIR"/bin/stateful-sqlite 'tasks') > /tmp/qa-repro-out-4 2> /tmp/qa-repro-err-4 || true
(cd "$REPRO_ROOT/work/03" && "$WORLD_DIR"/bin/stateful-sqlite 'tasks' '--have' 'deadbeef:4') > /tmp/qa-repro-out-5 2> /tmp/qa-repro-err-5 || true
(cd "$REPRO_ROOT/work/04" && "$WORLD_DIR"/bin/stateful-sqlite 'mcp') > /tmp/qa-repro-out-6 2> /tmp/qa-repro-err-6 || true
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/stateful-sqlite 'completeTask' '--id' 'task-1' '--if-state' 'oS0XYML7/YEfNgY-l:v1') > /tmp/qa-repro-out-7 2> /tmp/qa-repro-err-7 || true
(cd "$REPRO_ROOT/work/01" && "$WORLD_DIR"/bin/stateful-sqlite 'tasks' '--since' 'oS0XYML7/YEfNgY-l:v1') > /tmp/qa-repro-out-8 2> /tmp/qa-repro-err-8 || true
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/stateful-sqlite 'tasks') > /tmp/qa-repro-out-9 2> /tmp/qa-repro-err-9 || true
(cd "$REPRO_ROOT/work/03" && "$WORLD_DIR"/bin/stateful-sqlite 'tasks' '--until' 'true') > /tmp/qa-repro-out-10 2> /tmp/qa-repro-err-10 || true
(cd "$REPRO_ROOT/work/04" && "$WORLD_DIR"/bin/stateful-sqlite 'tasks') > /tmp/qa-repro-out-11 2> /tmp/qa-repro-err-11 || true
rm -rf /tmp/qa-repro-out-* /tmp/qa-repro-err-*
