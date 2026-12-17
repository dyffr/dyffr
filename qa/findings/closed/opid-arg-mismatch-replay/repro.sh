#!/usr/bin/env bash
# repro.sh for findings/opid-arg-mismatch-replay
# Self-contained; exits 0 when the bug is reproduced, 1 when clean.
set -u
W=${W:-/tmp/qa-session/world}
SLOT=/tmp/qa-session/agents/3-c
CACHE=${CACHE:-$SLOT/cache-repro}
STATE=${STATE:-$SLOT/state-repro}
mkdir -p "$CACHE" "$STATE"

shop() { env XDG_CACHE_HOME="$CACHE" XDG_STATE_HOME="$STATE" \
  DYFFR_QA_WORLD=$W DYFFR_QA_DB=$W/db DYFFR_QA_ENDPOINTS=$W/endpoints.json \
  "$W/bin/shop" "$@"; }

OP_ID="op-repro-$$"
CITY_A="R3CA_$$"
CITY_B="R3CB_$$"

TOK=$(shop orders --fields ship --budget 100 | head -1) || exit 1
BASE=${TOK#@}; BASE=${BASE%%~*}   # strip @ and ~ViewSig -> Scope/State:CAS

# 1) Commit the op-id with CITY_A
OUT1=$(shop updateOrder --id ord-002 --city "$CITY_A" --if-state "$BASE" --op-id "$OP_ID" 2>/dev/null)
RC1=$?
[ $RC1 -ne 0 ] && { echo "setup commit failed rc=$RC1"; exit 1; }

# 2) Replay SAME op-id + SAME if-state CAS with DIFFERENT args (CITY_B)
OUT2=$(shop updateOrder --id ord-002 --city "$CITY_B" --if-state "$BASE" --op-id "$OP_ID" 2>/dev/null)
RC2=$?
ERR2=$(shop updateOrder --id ord-002 --city "$CITY_B" --if-state "$BASE" --op-id "$OP_ID" 2>&1 >/dev/null)

# 3) Backend state: must still be CITY_A (no duplicate mutation), and
#    the mismatched replay must NOT have been flagged as OP_ID_CONFLICT.
CUR=$(shop orders --fields ship --budget 100 --format json 2>/dev/null | \
  python3 -c "import json,sys; d=json.load(sys.stdin); print(next(e['ship']['city'] for e in d['entities'] if e['id']=='ord-002'))")

echo "--- commit frame (rc=$RC1):"; echo "$OUT1"
echo "--- mismatched replay rc=$RC2 (stderr: $ERR2)"
echo "--- backend city: $CUR (expected $CITY_A)"

if [ "$RC2" -eq 0 ] && [ "$CUR" = "$CITY_A" ]; then
  echo "BUG REPRODUCED: arg-mismatch --op-id replay returned exit 0 with cached COMMITTED frame; no OP_ID_CONFLICT."
  exit 0
fi
echo "CLEAN: mismatched replay was rejected or mutated (rc2=$RC2 city=$CUR)"
exit 1
