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
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/u_cyJeXB:v1') > /tmp/qa-repro-out-0 2> /tmp/qa-repro-err-0 || true
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/shop 'orders') > /tmp/qa-repro-out-1 2> /tmp/qa-repro-err-1 || true
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/shop 'orders' '--fields' 'id,etaMin') > /tmp/qa-repro-out-2 2> /tmp/qa-repro-err-2 || true
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/shop 'orders' '--fields' 'id,etaMin') > /tmp/qa-repro-out-3 2> /tmp/qa-repro-err-3 || true
(cd "$REPRO_ROOT/work/04" && "$WORLD_DIR"/bin/shop 'orders' '--after' 'ord-001') > /tmp/qa-repro-out-4 2> /tmp/qa-repro-err-4 || true
(cd "$REPRO_ROOT/work/04" && "$WORLD_DIR"/bin/shop 'orders' '--have' 'deadbeef:4') > /tmp/qa-repro-out-5 2> /tmp/qa-repro-err-5 || true
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/shop 'updateOrder' '--id' 'ord-003' '--status' 'packed' '--plan' '--op-id' 'op-plan-02-mxj59nli-4') > /tmp/qa-repro-out-6 2> /tmp/qa-repro-err-6 || true
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/u_cyJeXB:v1') > /tmp/qa-repro-out-7 2> /tmp/qa-repro-err-7 || true
(cd "$REPRO_ROOT/work/04" && "$WORLD_DIR"/bin/shop 'orders' '--repair' 'spam-*') > /tmp/qa-repro-out-8 2> /tmp/qa-repro-err-8 || true
(cd "$REPRO_ROOT/work/04" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/u_cyJeXB:v1') > /tmp/qa-repro-out-9 2> /tmp/qa-repro-err-9 || true
(cd "$REPRO_ROOT/work/03" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/u_cyJeXB:v1') > /tmp/qa-repro-out-10 2> /tmp/qa-repro-err-10 || true
(cd "$REPRO_ROOT/work/01" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/u_cyJeXB:v1') > /tmp/qa-repro-out-11 2> /tmp/qa-repro-err-11 || true
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/u_cyJeXB:v1') > /tmp/qa-repro-out-12 2> /tmp/qa-repro-err-12 || true
(cd "$REPRO_ROOT/work/04" && "$WORLD_DIR"/bin/shop 'orders') > /tmp/qa-repro-out-13 2> /tmp/qa-repro-err-13 || true
(cd "$REPRO_ROOT/work/04" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/u_cyJeXB:v1') > /tmp/qa-repro-out-14 2> /tmp/qa-repro-err-14 || true
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/shop 'orders') > /tmp/qa-repro-out-15 2> /tmp/qa-repro-err-15 || true
(cd "$REPRO_ROOT/work/04" && "$WORLD_DIR"/bin/shop 'orders') > /tmp/qa-repro-out-16 2> /tmp/qa-repro-err-16 || true
(cd "$REPRO_ROOT/work/01" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/u_cyJeXB:v1') > /tmp/qa-repro-out-17 2> /tmp/qa-repro-err-17 || true
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/u_cyJeXB:v1') > /tmp/qa-repro-out-18 2> /tmp/qa-repro-err-18 || true
(cd "$REPRO_ROOT/work/04" && "$WORLD_DIR"/bin/shop 'orders') > /tmp/qa-repro-out-19 2> /tmp/qa-repro-err-19 || true
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/u_cyJeXB:v1') > /tmp/qa-repro-out-20 2> /tmp/qa-repro-err-20 || true
(cd "$REPRO_ROOT/work/04" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/u_cyJeXB:v1') > /tmp/qa-repro-out-21 2> /tmp/qa-repro-err-21 || true
(cd "$REPRO_ROOT/work/04" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/u_cyJeXB:v1') > /tmp/qa-repro-out-22 2> /tmp/qa-repro-err-22 || true
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/shop 'updateOrder' '--id' 'ord-003' '--status' 'packed' '--plan' '--op-id' 'op-plan-02-mxj59f5b-1') > /tmp/qa-repro-out-23 2> /tmp/qa-repro-err-23 || true
(cd "$REPRO_ROOT/work/03" && "$WORLD_DIR"/bin/shop 'orders') > /tmp/qa-repro-out-24 2> /tmp/qa-repro-err-24 || true
(cd "$REPRO_ROOT/work/01" && "$WORLD_DIR"/bin/shop 'orders') > /tmp/qa-repro-out-25 2> /tmp/qa-repro-err-25 || true
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/shop 'updateOrder' '--id' 'ord-003' '--status' 'packed' '--plan' '--op-id' 'op-plan-02-mxj59ims-2') > /tmp/qa-repro-out-26 2> /tmp/qa-repro-err-26 || true
(cd "$REPRO_ROOT/work/03" && "$WORLD_DIR"/bin/shop 'updateOrder' '--id' 'ord-004' '--status' 'packed' '--plan' '--op-id' 'op-plan-03-mxj59kwi-3') > /tmp/qa-repro-out-27 2> /tmp/qa-repro-err-27 || true
(cd "$REPRO_ROOT/work/03" && "$WORLD_DIR"/bin/shop 'orders') > /tmp/qa-repro-out-28 2> /tmp/qa-repro-err-28 || true
(cd "$REPRO_ROOT/work/01" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/u_cyJeXB:v1') > /tmp/qa-repro-out-29 2> /tmp/qa-repro-err-29 || true
(cd "$REPRO_ROOT/work/03" && "$WORLD_DIR"/bin/shop 'orders') > /tmp/qa-repro-out-30 2> /tmp/qa-repro-err-30 || true
(cd "$REPRO_ROOT/work/03" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/u_cyJeXB:v1') > /tmp/qa-repro-out-31 2> /tmp/qa-repro-err-31 || true
(cd "$REPRO_ROOT/work/01" && "$WORLD_DIR"/bin/shop 'orders') > /tmp/qa-repro-out-32 2> /tmp/qa-repro-err-32 || true
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/shop 'orders') > /tmp/qa-repro-out-33 2> /tmp/qa-repro-err-33 || true
(cd "$REPRO_ROOT/work/04" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/u_cyJeXB:v1') > /tmp/qa-repro-out-34 2> /tmp/qa-repro-err-34 || true
(cd "$REPRO_ROOT/work/01" && "$WORLD_DIR"/bin/shop 'orders' '--fields' 'id' '--budget' '5') > /tmp/qa-repro-out-35 2> /tmp/qa-repro-err-35 || true
(cd "$REPRO_ROOT/work/04" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/u_cyJeXB:v1') > /tmp/qa-repro-out-36 2> /tmp/qa-repro-err-36 || true
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/u_cyJeXB:v1') > /tmp/qa-repro-out-37 2> /tmp/qa-repro-err-37 || true
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/shop 'updateOrder' '--id' 'ord-003' '--status' 'packed' '--plan' '--op-id' 'op-plan-02-mxj59lhh-3') > /tmp/qa-repro-out-38 2> /tmp/qa-repro-err-38 || true
(cd "$REPRO_ROOT/work/03" && "$WORLD_DIR"/bin/shop 'updateOrder' '--id' 'ord-004' '--status' 'packed' '--plan' '--op-id' 'op-plan-03-mxj59inn-2') > /tmp/qa-repro-out-39 2> /tmp/qa-repro-err-39 || true
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/u_cyJeXB:v1') > /tmp/qa-repro-out-40 2> /tmp/qa-repro-err-40 || true
(cd "$REPRO_ROOT/work/04" && "$WORLD_DIR"/bin/shop 'orders' '--have' 'deadbeef:4') > /tmp/qa-repro-out-41 2> /tmp/qa-repro-err-41 || true
(cd "$REPRO_ROOT/work/01" && "$WORLD_DIR"/bin/shop 'orders' '--budget' '5') > /tmp/qa-repro-out-42 2> /tmp/qa-repro-err-42 || true
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/shop 'orders') > /tmp/qa-repro-out-43 2> /tmp/qa-repro-err-43 || true
(cd "$REPRO_ROOT/work/04" && "$WORLD_DIR"/bin/shop 'orders') > /tmp/qa-repro-out-44 2> /tmp/qa-repro-err-44 || true
(cd "$REPRO_ROOT/work/03" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/u_cyJeXB:v1') > /tmp/qa-repro-out-45 2> /tmp/qa-repro-err-45 || true
(cd "$REPRO_ROOT/work/01" && "$WORLD_DIR"/bin/shop 'orders') > /tmp/qa-repro-out-46 2> /tmp/qa-repro-err-46 || true
(cd "$REPRO_ROOT/work/01" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/u_cyJeXB:v1') > /tmp/qa-repro-out-47 2> /tmp/qa-repro-err-47 || true
(cd "$REPRO_ROOT/work/04" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/u_cyJeXB:v1') > /tmp/qa-repro-out-48 2> /tmp/qa-repro-err-48 || true
(cd "$REPRO_ROOT/work/04" && "$WORLD_DIR"/bin/shop 'orders' '--repair' 'spam-*') > /tmp/qa-repro-out-49 2> /tmp/qa-repro-err-49 || true
(cd "$REPRO_ROOT/work/03" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/u_cyJeXB:v1') > /tmp/qa-repro-out-50 2> /tmp/qa-repro-err-50 || true
(cd "$REPRO_ROOT/work/02" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/u_cyJeXB:v1') > /tmp/qa-repro-out-51 2> /tmp/qa-repro-err-51 || true
(cd "$REPRO_ROOT/work/01" && "$WORLD_DIR"/bin/shop 'orders') > /tmp/qa-repro-out-52 2> /tmp/qa-repro-err-52 || true
(cd "$REPRO_ROOT/work/03" && "$WORLD_DIR"/bin/shop 'orders' '--since' 'YXNe5sS6/u_cyJeXB:v1') > /tmp/qa-repro-out-53 2> /tmp/qa-repro-err-53 || true
(cd "$REPRO_ROOT/work/03" && "$WORLD_DIR"/bin/shop 'updateOrder' '--id' 'ord-004' '--status' 'packed' '--plan' '--op-id' 'op-plan-03-mxj59flg-1') > /tmp/qa-repro-out-54 2> /tmp/qa-repro-err-54 || true
(cd "$REPRO_ROOT/work/01" && "$WORLD_DIR"/bin/shop 'orders' '--fields' 'id' '--budget' '5') > /tmp/qa-repro-out-55 2> /tmp/qa-repro-err-55 || true
rm -rf /tmp/qa-repro-out-* /tmp/qa-repro-err-*
