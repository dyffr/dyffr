#!/usr/bin/env bash
# repro.sh for findings/progress-fd-ebadf-crash
# Exits 0 when the bug is reproduced (raw crash dump on stderr), 1 when clean.
set -u
W=${W:-/tmp/qa-session/world}
SLOT=/tmp/qa-session/agents/3-c
CACHE=${CACHE:-$SLOT/cache-repro}
STATE=${STATE:-$SLOT/state-repro}
mkdir -p "$CACHE" "$STATE"

shop() { env XDG_CACHE_HOME="$CACHE" XDG_STATE_HOME="$STATE" \
  DYFFR_QA_WORLD=$W DYFFR_QA_DB=$W/db DYFFR_QA_ENDPOINTS=$W/endpoints.json \
  "$W/bin/shop" "$@"; }

BASE=$(shop orders --budget 100 2>/dev/null | head -1) || exit 1
BASE=${BASE#@}; BASE=${BASE%%~*}

OUT=$(mktemp); ERR=$(mktemp)
shop updateOrder --id ord-002 --city "EBADF_$$" --if-state "$BASE" --op-id "op-ebadf-$$" \
  --until 'etaMin <= 0' --timeout 2s --progress-fd 99 >"$OUT" 2>"$ERR"
RC=$?

echo "--- exit=$RC stdout_bytes=$(wc -c <"$OUT")"
echo "--- stderr:"; cat "$ERR"

if [ "$RC" -eq 1 ] \
   && grep -q 'EBADF' "$ERR" \
   && grep -q 'writeProgressHeartbeatCore\|Bun v' "$ERR" \
   && ! head -c 1 "$ERR" | grep -q '{'; then
  echo "BUG REPRODUCED: unopened --progress-fd produced raw runtime crash dump on stderr (not structured JSON)."
  exit 0
fi
echo "CLEAN: stderr carried a structured JSON error."
exit 1
