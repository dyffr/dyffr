#!/usr/bin/env bash
# BUG: Field widening NEVER emits documented `~ <key> +/field <val>` delta ops;
# always emits a full Snapshot re-slice even when delta tokens are far below the
# documented 0.7 * SnapshotTokens promotion threshold.  Exit 0 = bug reproduced.
set -u
W=/tmp/qa-sessions/demo-qa/world-01
export XDG_CACHE_HOME=$W/xdg-cache XDG_STATE_HOME=$W/xdg-state
export DYFFR_QA_DB=$W/db DYFFR_QA_WORLD=$W TZ=UTC
SHOP=$W/bin/shop; DB=$W/db/orders.json
cp /tmp/qa-agent-01/orders.seed.json "$DB"; sleep 1.2

tok() { "$SHOP" "$@" 2>/dev/null | head -1 | sed 's/^@//'; }

T=$(tok orders --fields status)
echo "prior token: $T"

# CONTROL: delta engine + baseline work when fields are UNCHANGED
"$SHOP" updateOrder --id ord-002 --status packed --op-id wid-ctrl-1-$$ >/dev/null 2>&1
sleep 1.2
CTRL=$("$SHOP" orders --since "$T" --fields status 2>/dev/null)
echo "--- control (same fields) ---"; echo "$CTRL"
case "$CTRL" in
  *"~ ord-002 /status"*) echo "PASS-CTRL: delta engine works for unchanged view";;
  *) echo "FAIL-CTRL: no delta for unchanged view; test invalid"; exit 1;;
esac

T2=$(printf '%s\n' "$CTRL" | head -1 | sed 's/^@//')
OUT=$("$SHOP" orders --since "$T2" --fields status,tier 2>/dev/null)
echo "--- widening poll (status -> status,tier, state unchanged) ---"
echo "$OUT" | head -4
KIND=other
case "$OUT" in @*) KIND=snapshot;; esac
SLICES=$(printf '%s\n' "$OUT" | grep -c '^+ ' || true)
DELTAOPS=$(printf '%s\n' "$OUT" | grep -c '^~ .*+/tier' || true)
echo "observed kind=$KIND  '+ ' re-slice lines=$SLICES  '~ key +/tier' widening ops=$DELTAOPS"

SNAP_BYTES=$(printf '%s\n' "$OUT" | wc -c)
HDR=$(printf '%s\n' "$OUT" | head -1)
python3 - "$DB" <<'PY' > /tmp/qa-agent-01/wid_delta.txt
import json,sys
d=json.load(open(sys.argv[1]))
for o in d:
    print('~ %s +/tier "%s"' % (o["id"], o["tier"]))
PY
DELTA_BYTES=$(( $(wc -c < /tmp/qa-agent-01/wid_delta.txt) + $(printf '%s\n' "$HDR" | wc -c) ))
SNAP_TOK=$(( (SNAP_BYTES + 3) / 4 ))
DELTA_TOK=$(( (DELTA_BYTES + 3) / 4 ))
LIMIT=$(( (SNAP_TOK * 7 + 9) / 10 ))
echo "snapshot bytes=$SNAP_BYTES -> ${SNAP_TOK} tok; hypothetical delta bytes=$DELTA_BYTES -> ${DELTA_TOK} tok; 0.7*S limit=$LIMIT"

if [ "$KIND" = "snapshot" ] && [ "$SLICES" -ge 20 ] && [ "$DELTAOPS" -eq 0 ] && [ "$DELTA_TOK" -lt "$LIMIT" ]; then
  echo "BUG-REPRODUCED: widening emitted full Snapshot ($SLICES '+ ' re-slices, 0 '~ +/tier' ops) although delta tokens ($DELTA_TOK) < 0.7 * snapshot tokens (limit $LIMIT)."
  exit 0
fi
echo "CLEAN: widening behavior matches docs."
exit 1
