#!/usr/bin/env bash
# repro.sh for findings/intent-filename-poisoning
# Poisons the per-agent intents dir and proves:
#   A) forged ver-1 COMMITTED record -> fresh mutation silently replays another op's frame (exit 0)
#   B) foreign ProtocolVer=2 header record -> sticky AMBIGUOUS_COMMIT exit 6 on a fresh op-id
# Exits 0 when the bug is reproduced, 1 when clean.
set -u
W=${W:-/tmp/qa-session/world}
SLOT=/tmp/qa-session/agents/3-c
CACHE=${CACHE:-$SLOT/cache-repro}
STATE=${STATE:-$SLOT/state-repro}
mkdir -p "$CACHE" "$STATE"
D="$CACHE/shop/dyffr"
TAG="r$$"

shop() { env XDG_CACHE_HOME="$CACHE" XDG_STATE_HOME="$STATE" \
  DYFFR_QA_WORLD=$W DYFFR_QA_DB=$W/db DYFFR_QA_ENDPOINTS=$W/endpoints.json \
  "$W/bin/shop" "$@"; }

base() { shop orders --budget 100 2>/dev/null | head -1 | sed 's/^@//;s/~.*//'; }
scope_dir() { ls "$D/intents/1" | head -1; }   # single scope in default preset

MUT() { # MUT <city> <if-state> <op-id>  -> mutates spam-16 city
  shop updateOrder --id spam-16 --city "$1" --if-state "$2" --op-id "$3"; }

# 0) seed a real COMMITTED intent record
SEEDBASE=$(base)
MUT "SEED_$TAG" "$SEEDBASE" "op-seed-$TAG" >/dev/null 2>&1 || { echo "seed failed"; exit 1; }
SD=$(scope_dir)
SRC="$D/intents/1/$SD/op-seed-$TAG.bin"
[ -f "$SRC" ] || { echo "no intent record written"; exit 1; }

# A) forge: copy the COMMITTED record under a different op-id filename.
# The victim caller passes the SAME --if-state the forged record recorded
# (attacker-authored file, so its expectedCas is attacker-known).
cp "$SRC" "$D/intents/1/$SD/op-forged-$TAG.bin"
OUT=$(MUT "FORGED_$TAG" "$SEEDBASE" "op-forged-$TAG" 2>/dev/null); RCA=$?
echo "--- A) forged-intent mutation exit=$RCA frame:"; echo "$OUT"

# B) foreign ProtocolVer header record under the ver-1 intents dir
python3 - "$SRC" "$D/intents/1/$SD/op-foreign-$TAG.bin" <<'EOF'
import sys
b = bytearray(open(sys.argv[1],'rb').read())
b[4:6] = b'\x00\x02'          # header ProtocolVer 1 -> 2
open(sys.argv[2],'wb').write(bytes(b))
EOF
BASE=$(base)
OUTB=$(MUT "FOREIGN_$TAG" "$BASE" "op-foreign-$TAG" 2>"$SLOT/fb-$TAG.err"); RCB=$?
echo "--- B) foreign-ver intent mutation exit=$RCB stdout:"; echo "$OUTB"
echo "--- B) stderr: $(head -c 200 "$SLOT/fb-$TAG.err")"

# cleanup poison files (keep repro state clean for reruns)
rm -f "$D/intents/1/$SD/op-forged-$TAG.bin"* "$D/intents/1/$SD/op-foreign-$TAG.bin"*

# Bug = A replays a cached frame with exit 0 for a brand-new op-id AND B fail-closes with 6
if [ "$RCA" -eq 0 ] && [ "$RCB" -eq 6 ]; then
  echo "BUG REPRODUCED: intents matched by filename only (forged record replayed exit 0); foreign-ver record fail-closed exit 6."
  exit 0
fi
echo "CLEAN"
exit 1
