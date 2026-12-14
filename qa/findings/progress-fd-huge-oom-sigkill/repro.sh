#!/usr/bin/env bash
# repro: shop --progress-fd <huge-int> -> SIGKILL (exit 137), empty stdout+stderr
# exit 0 = reproduced, 1 = clean/fixed
set -u
W="${QA_WORLD_DIR:?set QA_WORLD_DIR to the live world dir}"
XDG_CACHE_HOME="$(mktemp -d /tmp/a2-repro-cache.XXXXXX)"
XDG_STATE_HOME="$(mktemp -d /tmp/a2-repro-state.XXXXXX)"
export XDG_CACHE_HOME XDG_STATE_HOME
export DYFFR_QA_WORLD="$W" DYFFR_QA_DB="$W/db" DYFFR_QA_ENDPOINTS="$W/endpoints.json"
trap 'rm -rf "$XDG_CACHE_HOME" "$XDG_STATE_HOME"' EXIT

OUT="$(mktemp)"; ERR="$(mktemp)"
shop updateOrder --id spam-01 --status packed --op-id a2-repro-pf-huge \
  --until 'false' --timeout 1s --progress-fd 2147483647 \
  >"$OUT" 2>"$ERR"
rc=$?

if [ "$rc" -eq 137 ] && [ ! -s "$OUT" ] && [ ! -s "$ERR" ]; then
  echo "REPRODUCED: exit=$rc, stdout=$(wc -c <"$OUT")B, stderr=$(wc -c <"$ERR")B (SIGKILL/OOM, both channels empty)"
  exit 0
fi
if [ "$rc" -ge 0 ] && [ "$rc" -le 6 ]; then
  echo "CLEAN: exit=$rc in documented lattice; stderr: $(head -c 200 "$ERR")"
  exit 1
fi
echo "OTHER: exit=$rc (not 137, not lattice); stdout=$(wc -c <"$OUT")B stderr: $(head -c 200 "$ERR")"
exit 1
