#!/bin/bash
# Repro: OCC CAS_CONFLICT "exact divergence" degenerates into a full snapshot
# whenever >=2 entities changed between the caller's expected CAS and the
# backend's actual CAS -- even with a TRAILER-LESS --if-state token (the
# landing-copy.md Turn 5a variant). Control case (exactly 1 entity changed)
# must still yield the exact delta, proving the discriminator.
# exit 0 = bug reproduced; exit 1 = clean.
set -u
W=/tmp/qa-sessions/landing-qa/world-03
S=$W/bin/shop
seed() { # $1 = dir ; writes a 4-order seed db
  mkdir -p "$1/db"
  cat > "$1/db/orders.json" <<'JSON'
[
 {"id":"ord-001","customer":"alice","tier":"vip","status":"pending","ship":{"city":"NYC","zip":"10001","note":"leave"},"items":{"sku-9":{"sku":"sku-9","qty":1,"price":50}},"etaMin":25,"updatedAt":"2026-01-01T00:00:00.000Z","cardToken":"tok_a1","reqId":"req_a"},
 {"id":"ord-002","customer":"bob","tier":"std","status":"pending","ship":{"city":"SF","zip":"94102","note":"gate"},"items":{"sku-4":{"sku":"sku-4","qty":2,"price":20}},"etaMin":40,"updatedAt":"2026-01-01T00:00:00.000Z","cardToken":"tok_b2","reqId":"req_b"},
 {"id":"ord-003","customer":"carl","tier":"std","status":"pending","ship":{"city":"TX","zip":"73301","note":"dock"},"items":{"sku-8":{"sku":"sku-8","qty":1,"price":45}},"etaMin":35,"updatedAt":"2026-01-01T00:00:00.000Z","cardToken":"tok_c3","reqId":"req_c"},
 {"id":"ord-004","customer":"dana","tier":"std","status":"pending","ship":{"city":"LA","zip":"90001","note":"desk"},"items":{"sku-2":{"sku":"sku-2","qty":1,"price":80}},"etaMin":18,"updatedAt":"2026-01-01T00:00:00.000Z","cardToken":"tok_d4","reqId":"req_d"}
]
JSON
}
run_env() { export XDG_CACHE_HOME=$1/cache XDG_STATE_HOME=$1/state DYFFR_QA_DB=$1/db DYFFR_QA_WORLD=$W TZ=UTC; }
sre_edit() { # $1=db-dir $2..= "id:field:value" triples ; bumps rev
  python3 - "$@" <<'PY'
import json,sys
base=sys.argv[1].rstrip('/')+'/db/'
o=json.load(open(base+'orders.json'))
for spec in sys.argv[2:]:
    wid,field,val=spec.split(':',2)
    for e in o:
        if e['id']==wid: e[field]=val
json.dump(o,open(base+'orders.json','w'))
try: bs=json.load(open(base+'backend-state.json')); bs['rev']+=1
except Exception: bs={"rev":2,"ops":{}}
json.dump(bs,open(base+'backend-state.json','w'))
PY
}
R1=$(mktemp -d /tmp/qa03-f1a.XXXX); R2=$(mktemp -d /tmp/qa03-f1b.XXXX)
for d in "$R1" "$R2"; do mkdir -p $d/cache $d/state; seed "$d"; done

# ---- CASE A (bug): TWO entities changed upstream, then OCC collision ----
run_env "$R1"
TOK=$($S orders --fields status --budget 75 | head -1 | sed 's/^@//;s/~.*//')   # trailer-less
sre_edit "$R1" "ord-002:status:packed" "ord-003:status:packed"                   # 2 entity changes, 1 CAS bump
$S updateOrder --id ord-001 --status shipped --op-id op-r1 --if-state "$TOK" > $R1/out 2> $R1/err
rcA=$?
plusA=$(grep -c '^+ ' "$R1/out" || true); tildeA=$(grep -c '^~ ' "$R1/out" || true)
codeA=$(python3 -c "import json,sys;print(json.load(open('$R1/err')).get('code',''))" 2>/dev/null)
echo "CASE A (2 entities changed): exit=$rcA code=$codeA delta_lines=$tildeA snapshot_plus_lines=$plusA"
echo "--- stdout ---"; cat "$R1/out"

# ---- CASE B (control): exactly ONE entity changed upstream ----
run_env "$R2"
TOKB=$($S orders --fields status --budget 75 | head -1 | sed 's/^@//;s/~.*//')
sre_edit "$R2" "ord-004:status:packed"                                           # 1 entity change
$S updateOrder --id ord-001 --status shipped --op-id op-r2 --if-state "$TOKB" > $R2/out 2> $R2/err
rcB=$?
plusB=$(grep -c '^+ ' "$R2/out" || true); tildeB=$(grep -c '^~ ' "$R2/out" || true)
codeB=$(python3 -c "import json,sys;print(json.load(open('$R2/err')).get('code',''))" 2>/dev/null)
echo "CASE B (1 entity changed, control): exit=$rcB code=$codeB delta_lines=$tildeB snapshot_plus_lines=$plusB"
echo "--- stdout ---"; cat "$R2/out"

# reproduced = conflict path degenerated in A (>=2 '+' snapshot lines) while control B kept exact delta
if [ "$rcA" = "4" ] && [ "$codeA" = "CAS_CONFLICT" ] && [ "$plusA" -ge 2 ] && \
   [ "$rcB" = "4" ] && [ "$codeB" = "CAS_CONFLICT" ] && [ "$plusB" -eq 0 ] && [ "$tildeB" -ge 1 ]; then
  echo "REPRODUCED"; exit 0
fi
echo "CLEAN"; exit 1
