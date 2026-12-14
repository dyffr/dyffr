#!/usr/bin/env bash
# Finding: mutate-viewsig-full-snapshot-bloat
# When --if-state carries a ViewSig trailer (f<Fields>/a/c tags, which every
# --fields/--budget read produces), the post-commit mutation frame degenerates to
# a FULL default-fieldset snapshot (~3.7KB, all entities as '+') instead of the
# minimal delta, ignoring both the caller's field set and window. The identical
# mutation with the ViewSig stripped emits a ~60B delta. Docs promise delta
# frames for committed mutations and +/-60x context savings (Token Economics).
# exit 0 = bug reproduced, exit 1 = clean.
set -u
W=/tmp/qa-sessions/demo-qa/world-04
export XDG_STATE_HOME=$W/xdg-state DYFFR_QA_DB=$W/db TZ=UTC
SHOP=$W/bin/shop
FC=/tmp/qa4/mut-fresh-cache; rm -rf $FC; mkdir -p $FC
[[ -x $SHOP ]] || { echo "ENV FAILURE"; exit 2; }
python3 -c "import json;json.dump({'rev':1000,'ops':{}},open('$W/db/backend-state.json','w'))"
export XDG_CACHE_HOME=$FC

# entity states: ord-002 pending, ord-003 canceled -> we flip ord-003 to pending (real change)
T=$($SHOP orders --fields status,items --budget 75 2>/dev/null | head -1 | sed 's/^@//')
echo "token with ViewSig: $T"

$SHOP updateOrder --id ord-003 --status pending --if-state "$T" --op-id mut-vs-1 >/tmp/qa4/mv1.out 2>/tmp/qa4/mv1.err; EC1=$?
B1=$(wc -c </tmp/qa4/mv1.out); H1=$(head -1 /tmp/qa4/mv1.out)
echo "--- mutation WITH ViewSig: exit=$EC1 bytes=$B1 head=$H1 ---"

# restore entity, then identical change with ViewSig stripped
python3 -c "import json;json.dump({'rev':1001,'ops':{}},open('$W/db/backend-state.json','w'))"
TS=$($SHOP orders --fields status,items --budget 75 2>/dev/null | head -1 | sed 's/^@//')
TS="${TS%%~*}"
$SHOP updateOrder --id ord-003 --status canceled --if-state "$TS" --op-id mut-vs-2 >/tmp/qa4/mv2.out 2>/tmp/qa4/mv2.err; EC2=$?
B2=$(wc -c </tmp/qa4/mv2.out); H2=$(head -1 /tmp/qa4/mv2.out)
echo "--- mutation WITHOUT ViewSig: exit=$EC2 bytes=$B2 head=$H2 ---"

BUG=0
# ViewSig-carrying mutation must not degenerate to a full snapshot of every entity
if [[ $B1 -gt 1000 ]] && grep -q '^+ ord-001 ' /tmp/qa4/mv1.out; then
  echo "BUG: ViewSig-carrying mutation emitted $B1-byte full snapshot (all entities '+')"
  NPLUS=$(grep -c '^+ ' /tmp/qa4/mv1.out)
  echo "     '+' lines: $NPLUS (caller already held these entities via --if-state)"
  BUG=1
fi
if [[ $EC1 -ne 0 ]]; then echo "NOTE: mutation exit=$EC1"; fi
if [[ $B2 -lt 200 ]] && [[ $EC2 -eq 0 ]]; then
  echo "CONTRAST: identical mutation without ViewSig = $B2 bytes (minimal delta)"
fi
if [[ $BUG -eq 1 ]]; then echo "RESULT: BUG REPRODUCED"; exit 0; fi
echo "RESULT: clean"; exit 1
