#!/usr/bin/env bash
# Repro: window entrant inside prior cut range never revealed; ViewSig-gated
# write to the never-transmitted entity succeeds (exit 0), out-of-cut aborts 4.
# exit 0 = bug reproduced, 1 = clean/not reproduced.
set -u
W=/tmp/qa-sessions/landing-qa/world-02
export XDG_CACHE_HOME=$W/xdg-cache XDG_STATE_HOME=$W/xdg-state \
       DYFFR_QA_DB=$W/db DYFFR_QA_WORLD=$W TZ=UTC
B=$W/bin/shop
DB=$W/db/orders.json

cp "$DB" /tmp/repro02-backup-orders.json
restore() { cp /tmp/repro02-backup-orders.json "$DB"; }
trap restore EXIT

TS=$(date +%s)-$$

# --- normalize seed: ord-001 vip, ord-004 vip, ord-002/003 std, all pending ---
python3 - "$DB" <<'PY'
import json,sys
p=sys.argv[1]
o=json.load(open(p))
ids={x['id'] for x in o}
if 'ord-004' not in ids:
    o.append({"id":"ord-004","customer":"dana","tier":"vip","status":"pending",
      "ship":{"city":"LA","zip":"90001","note":"desk"},
      "items":{"sku-2":{"sku":"sku-2","qty":1,"price":80}},
      "etaMin":18,"updatedAt":"2026-01-01T00:00:00.000Z",
      "cardToken":"tok_ord_004_repro","reqId":"req_dana"})
for x in o:
    x['status']='pending'
    x['tier']={'ord-001':'vip','ord-004':'vip'}.get(x['id'],'std')
json.dump(o,open(p,'w'),indent=2)
PY

# --- Turn-1-equivalent slice: window must be {ord-001, ord-004}, cut cord-004 ---
OUT=$($B orders --fields status,ship,etaMin --budget 55) || exit 1
T0=$(printf '%s\n' "$OUT" | head -1 | sed 's/^@//')
case "$T0" in *cord-004*) ;; *) echo "PRECONDITION FAIL: cut not cord-004 (T0=$T0)"; exit 1;; esac
if printf '%s\n' "$OUT" | grep -q '^+ ord-002'; then
  echo "PRECONDITION FAIL: ord-002 already transmitted at baseline"; exit 1
fi

# --- upstream: delete in-window ord-004 + CAS bump via no-op API mutation ---
python3 - "$DB" <<'PY'
import json,sys
p=sys.argv[1]
o=[x for x in json.load(open(p)) if x['id']!='ord-004']
json.dump(o,open(p,'w'),indent=2)
PY
$B updateOrder --id ord-002 --status pending --op-id "repro02-noop-$TS" >/dev/null || exit 1

# --- poll: entrant ord-002 must be revealed, but is it? ---
FRAME_RAW=$($B orders --fields status,ship,etaMin --budget 55 --since "$T0" 2>&1) || exit 1
FRAME=$(printf '%s\n' "$FRAME_RAW" | head -1 | sed 's/^@//')
echo "--- delta frame ---"; printf '%s\n' "$FRAME_RAW"
case "$FRAME" in *cord-002*) ;; *) echo "FAIL: cut did not move to cord-002"; exit 1;; esac
printf '%s\n' "$FRAME_RAW" | grep -q '^- ord-004' || { echo "FAIL: tombstone missing"; exit 1; }
if printf '%s\n' "$FRAME_RAW" | grep -Eq '^[>+~] ord-002( |$|=)'; then
  echo "CLEAN: entrant ord-002 was revealed"; exit 1
fi
if printf '%s\n' "$FRAME_RAW" | grep -q '^= *$'; then
  echo "CLEAN: frame is unchanged marker (no entrant claimed)"; exit 1
fi

# --- composition: ViewSig-gated write to the never-transmitted entrant ---
$B updateOrder --id ord-002 --status packed --if-state "$FRAME" \
   --op-id "repro02-blindspot-$TS" >/dev/null 2>&1
BS=$?
$B updateOrder --id ord-003 --status packed --if-state "$FRAME" \
   --op-id "repro02-control-$TS" >/dev/null 2>&1
CTRL=$?

echo "blind-spot write on never-transmitted ord-002: exit=$BS (expected 0 = guard passed)"
echo "control write on out-of-cut ord-003:          exit=$CTRL (expected 4 HIDDEN_TARGET)"

if [ "$BS" -eq 0 ] && [ "$CTRL" -eq 4 ]; then
  echo "REPRODUCED: entrant never revealed + ViewSig write on unreceived entity succeeds"
  exit 0
fi
echo "NOT REPRODUCED (bs=$BS ctrl=$CTRL)"
exit 1
