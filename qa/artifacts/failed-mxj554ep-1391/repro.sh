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
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/m1H2D92s:v1') > /tmp/qa-repro-out-0 2> /tmp/qa-repro-err-0 || true
(cd "$REPRO_ROOT/work/03" && "$WORLD_DIR"/bin/shop 'orders' '--fields' 'id') > /tmp/qa-repro-out-1 2> /tmp/qa-repro-err-1 || true
(cd "$REPRO_ROOT/work/04" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/m1H2D92s:v1~dZZunknown') > /tmp/qa-repro-out-2 2> /tmp/qa-repro-err-2 || true
(cd "$REPRO_ROOT/work/04" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/m1H2D92s:v1') > /tmp/qa-repro-out-3 2> /tmp/qa-repro-err-3 || true
(cd "$REPRO_ROOT/work/03" && "$WORLD_DIR"/bin/shop 'updateOrder' '--id' 'ord-004' '--status' 'packed' '--plan' '--op-id' 'op-plan-03-mxj5552n-1') > /tmp/qa-repro-out-4 2> /tmp/qa-repro-err-4 || true
(cd "$REPRO_ROOT/work/03" && "$WORLD_DIR"/bin/shop 'updateOrder' '--id' 'ord-004' '--status' 'shipped' '--if-state' 'YXNe5sS6/m1H2D92s:v1~fCAA' '--op-id' 'op-masked-03-mxj555db-2' '--plan') > /tmp/qa-repro-out-5 2> /tmp/qa-repro-err-5 || true
(cd "$REPRO_ROOT/work/01" && "$WORLD_DIR"/bin/shop 'orders' '--fields' 'id,status,customer,tier' '--since' 'YXNe5sS6/m1H2D92s:v1~fiAA') > /tmp/qa-repro-out-6 2> /tmp/qa-repro-err-6 || true
(cd "$REPRO_ROOT/work/01" && "$WORLD_DIR"/bin/shop 'orders') > /tmp/qa-repro-out-7 2> /tmp/qa-repro-err-7 || true
(cd "$REPRO_ROOT/work/04" && "$WORLD_DIR"/bin/shop 'orders') > /tmp/qa-repro-out-8 2> /tmp/qa-repro-err-8 || true
(cd "$REPRO_ROOT/work/01" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/m1H2D92s:v1') > /tmp/qa-repro-out-9 2> /tmp/qa-repro-err-9 || true
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/shop 'orders') > /tmp/qa-repro-out-10 2> /tmp/qa-repro-err-10 || true
(cd "$REPRO_ROOT/work/03" && "$WORLD_DIR"/bin/shop 'orders') > /tmp/qa-repro-out-11 2> /tmp/qa-repro-err-11 || true
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/shop 'orders' '--fields' 'id,status,customer,tier' '--since' 'YXNe5sS6/m1H2D92s:v1~figA') > /tmp/qa-repro-out-12 2> /tmp/qa-repro-err-12 || true
(cd "$REPRO_ROOT/work/03" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/m1H2D92s:v1') > /tmp/qa-repro-out-13 2> /tmp/qa-repro-err-13 || true
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/shop 'orders' '--fields' 'id,status,customer') > /tmp/qa-repro-out-14 2> /tmp/qa-repro-err-14 || true
(cd "$REPRO_ROOT/work/01" && "$WORLD_DIR"/bin/shop 'orders' '--fields' 'id,status') > /tmp/qa-repro-out-15 2> /tmp/qa-repro-err-15 || true
rm -rf /tmp/qa-repro-out-* /tmp/qa-repro-err-*
