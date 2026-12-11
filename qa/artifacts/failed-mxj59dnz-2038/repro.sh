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
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/shop 'updateOrder' '--id' 'ord-003' '--status' 'packed' '--if-state' 'YXNe5sS6/dN6xmdqA:v1' '--op-id' 'op-cas-02-mxj59mas-5') > /tmp/qa-repro-out-0 2> /tmp/qa-repro-err-0 || true
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/shop 'updateOrder' '--id' 'ord-003' '--status' 'packed' '--if-state' 'YXNe5sS6/dN6xmdqA:v1' '--op-id' 'op-cas-02-mxj59hiu-2') > /tmp/qa-repro-out-1 2> /tmp/qa-repro-err-1 || true
rm -rf /tmp/qa-repro-out-* /tmp/qa-repro-err-*
