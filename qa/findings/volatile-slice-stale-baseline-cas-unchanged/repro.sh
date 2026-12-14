#!/usr/bin/env bash
# Finding: volatile-slice-stale-baseline-cas-unchanged
# When --fields includes a volatile attribute (etaMin), docs require the
# loaded-baseline view-slice equality path (tryFrameUnchanged MUST return null),
# and the emitted slice must reflect LIVE backend values. Observed: with CAS
# unchanged, the poll returns "=" despite a changed volatile value (A),
# and field-widening emits the STALE cached baseline value (B).
# exit 0 = bug reproduced, exit 1 = clean.
set -u
W=/tmp/qa-sessions/demo-qa/world-04
export XDG_CACHE_HOME=$W/xdg-cache XDG_STATE_HOME=$W/xdg-state DYFFR_QA_DB=$W/db TZ=UTC
SHOP=$W/bin/shop
DB=$W/db/orders.json
BS=$W/db/backend-state.json
mkdir -p /tmp/qa4
cp "$DB" /tmp/qa4/f1-orig-orders.json
cp "$BS" /tmp/qa4/f1-orig-backend.json
restore() { cp /tmp/qa4/f1-orig-orders.json "$DB"; cp /tmp/qa4/f1-orig-backend.json "$BS"; }
trap restore EXIT

python3 - <<'EOF'
import json
json.dump({"rev":400,"ops":{}},open("/tmp/qa-sessions/demo-qa/world-04/db/backend-state.json","w"))
d=json.load(open("/tmp/qa-sessions/demo-qa/world-04/db/orders.json"))
for o in d: o["etaMin"]=111; o["status"]="pending"
json.dump(d,open("/tmp/qa-sessions/demo-qa/world-04/db/orders.json","w"))
EOF

T=$($SHOP orders --fields status,items,etaMin --budget 75 2>/dev/null | head -1)
echo "baseline token: $T"

# A: change volatile value live, CAS unchanged, same fields -> must NOT be "="
python3 - <<'EOF'
import json
d=json.load(open("/tmp/qa-sessions/demo-qa/world-04/db/orders.json"))
for o in d: o["etaMin"]=222
json.dump(d,open("/tmp/qa-sessions/demo-qa/world-04/db/orders.json","w"))
EOF
OUT_A=$($SHOP orders --since "${T#@}" --fields status,items,etaMin --budget 75 2>/dev/null)
echo "--- poll (same fields incl etaMin, live etaMin 111->222, CAS unchanged) ---"
echo "$OUT_A"
BUG_A=0
if echo "$OUT_A" | head -1 | grep -q '^=$'; then
  echo "BUG A: frame claims unchanged '=' although rendered etaMin slice changed (111->222)"
  BUG_A=1
fi

# B2: widen fields with CAS UNCHANGED -> must show LIVE value, not cached baseline value
python3 - <<'EOF'
import json
json.dump({"rev":404,"ops":{}},open("/tmp/qa-sessions/demo-qa/world-04/db/backend-state.json","w"))
d=json.load(open("/tmp/qa-sessions/demo-qa/world-04/db/orders.json"))
for o in d: o["etaMin"]=111
json.dump(d,open("/tmp/qa-sessions/demo-qa/world-04/db/orders.json","w"))
EOF
T3=$($SHOP orders --fields status,items --budget 75 2>/dev/null | head -1)
python3 - <<'EOF'
import json
d=json.load(open("/tmp/qa-sessions/demo-qa/world-04/db/orders.json"))
for o in d: o["etaMin"]=444
json.dump(d,open("/tmp/qa-sessions/demo-qa/world-04/db/orders.json","w"))
EOF
OUT_C=$($SHOP orders --since "${T3#@}" --fields status,items,etaMin --budget 75 2>/dev/null)
echo "--- widen to etaMin (baseline cached 111, live 444, CAS unchanged) ---"
echo "$OUT_C"
BUG_C=0
if echo "$OUT_C" | grep -q 'etaMin 111'; then
  echo "BUG B2: widening with CAS unchanged emitted STALE cached etaMin=111 instead of live 444"
  BUG_C=1
fi

if [[ $BUG_A -eq 1 || $BUG_C -eq 1 ]]; then
  echo "RESULT: BUG REPRODUCED (A=$BUG_A B2=$BUG_C)"
  exit 0
fi
echo "RESULT: clean"
exit 1
