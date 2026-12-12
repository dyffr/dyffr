#!/bin/bash
# Repro: ViewSig forged-trailer guard bypass (e2e-occ-viewsig-race, slot b)
# V1: forged c<CutKey> on cache hit  -> mutate target outside true transmitted window
# V2: forged c<CutKey> on cache miss (fresh XDG cache) -> same bypass
# V3: bare token with NO ViewSig after a masked+windowed-only read -> unmasked unwindowed write
# Exits 0 when bug reproduced, 1 when clean.
set -u
W=${W:-/tmp/qa-session/world}
S=/tmp/qa-session/agents/b-repro
mkdir -p "$S/cache-fv" "$S/state-fv"
export XDG_CACHE_HOME="$S/cache-fv" XDG_STATE_HOME="$S/state-fv"
export DYFFR_QA_WORLD=$W DYFFR_QA_DB=$W/db DYFFR_QA_ENDPOINTS=$W/endpoints.json
SHOP="$W/bin/shop"
UNIQ() { echo "qa-fv-$(date +%s%N)-$RANDOM"; }

status_of() { "$SHOP" orders --fields status --format json 2>/dev/null \
  | python3 -c "import json,sys;print([e['status'] for e in json.load(sys.stdin)['entities'] if e['id']=='$1'][0])" 2>/dev/null; }

OK=0

# ---------- V1: cache HIT, forged cut key ----------
for attempt in 1 2 3 4 5; do
  # warm cache with a masked+windowed read; capture header (true cut is far below spam-16)
  "$SHOP" orders --fields status,ship --budget 30 >/dev/null 2>&1
  H=$("$SHOP" orders --fields status,ship --budget 30 2>/dev/null | head -1 | sed 's/^@//')
  [ -z "$H" ] && continue
  SC=$(echo "$H" | cut -d/ -f1); ST=$(echo "$H" | cut -d/ -f2 | cut -d: -f1); CA=$(echo "$H" | cut -d: -f2 | cut -d~ -f1)
  FORGED="$SC/$ST:$CA~fwAA,cspam-16"
  U=$(UNIQ)
  "$SHOP" updateOrder --id spam-16 --status shipped --if-state "$FORGED" --op-id "$U" >/dev/null 2>"$S/fv.err"
  code=$?
  echo "[V1 attempt $attempt] honest=$H forged=$FORGED exit=$code $(head -c 80 "$S/fv.err")"
  if [ "$code" = "0" ]; then
    F=$(status_of spam-16)
    if [ "$F" = "shipped" ]; then
      echo "REPRODUCED V1: forged c<CutKey> on cache hit mutated spam-16 outside true window ($H)."
      OK=1
    fi
    break
  fi
done
# reset
T=$(status_of spam-16 >/dev/null; "$SHOP" orders --fields id,status --format json 2>/dev/null | python3 -c "import json,sys;print(json.load(sys.stdin)['token'])" 2>/dev/null)
[ -n "${T:-}" ] && "$SHOP" updateOrder --id spam-16 --status pending --if-state "$T" --op-id "$(UNIQ)" >/dev/null 2>&1

# ---------- V2: cache MISS, forged cut key ----------
for attempt in 1 2 3 4 5; do
  export XDG_CACHE_HOME="$S/cache-fv-miss$attempt-$RANDOM"   # cold cache -> forced cache miss
  mkdir -p "$XDG_CACHE_HOME"
  H=$("$SHOP" orders --fields id,status --budget 30 2>/dev/null | head -1 | sed 's/^@//')
  [ -z "$H" ] && continue
  SC=$(echo "$H" | cut -d/ -f1); ST=$(echo "$H" | cut -d/ -f2 | cut -d: -f1); CA=$(echo "$H" | cut -d: -f2 | cut -d~ -f1)
  FORGED="$SC/$ST:$CA~fwAA,cspam-16"
  U=$(UNIQ)
  "$SHOP" updateOrder --id spam-16 --status shipped --if-state "$FORGED" --op-id "$U" >/dev/null 2>"$S/fv2.err"
  code=$?
  echo "[V2 attempt $attempt] base=$H forged=$FORGED exit=$code $(head -c 80 "$S/fv2.err")"
  if [ "$code" = "0" ]; then
    F=$(status_of spam-16)
    if [ "$F" = "shipped" ]; then
      echo "REPRODUCED V2: forged c<CutKey> on cache miss mutated spam-16 (fail-closed bound check did not fire)."
      OK=1
    fi
    break
  fi
done

# ---------- V3: bare no-ViewSig token after masked+windowed-only read ----------
for attempt in 1 2 3 4 5; do
  "$SHOP" orders --fields status --budget 30 >/dev/null 2>&1
  H=$("$SHOP" orders --fields status --budget 30 2>/dev/null | head -1 | sed 's/^@//')
  [ -z "$H" ] && continue
  case "$H" in *~*,*) ;; *) continue ;; esac   # require a real masked+windowed trailer
  SC=$(echo "$H" | cut -d/ -f1); ST=$(echo "$H" | cut -d/ -f2 | cut -d: -f1); CA=$(echo "$H" | cut -d: -f2 | cut -d~ -f1)
  BARE="$SC/$ST:$CA"
  U=$(UNIQ)
  "$SHOP" updateOrder --id spam-16 --status shipped --if-state "$BARE" --op-id "$U" >/dev/null 2>"$S/fv3.err"
  code=$?
  echo "[V3 attempt $attempt] masked=$H bare=$BARE exit=$code $(head -c 80 "$S/fv3.err")"
  if [ "$code" = "0" ]; then
    echo "REPRODUCED V3: trailer-less token minted from a masked windowed read authorized mutating never-transmitted spam-16."
    OK=1; break
  fi
done

if [ "$OK" = "1" ]; then exit 0; fi
echo "CLEAN: ViewSig guards held."; exit 1
