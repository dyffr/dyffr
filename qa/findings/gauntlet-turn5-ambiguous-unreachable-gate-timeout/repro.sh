#!/bin/bash
# Repro: landing-copy.md Turn 5b-5c (lines 136-148) / demo Turn 5: agent sends a
# gated mutation whose --until predicate is UNSATISFIED (tempC<=75 with tempC=88;
# here etaMin<=15 with etaMin=25) with the drop_after_commit fault active.
# Promised: commit happens, socket drop -> "?!" op-id, exit 6 AMBIGUOUS_COMMIT,
# ZERO token; exact retry reconciles with the patch applied exactly once.
# Observed: gate blocks BEFORE commit (architecture.md:177), fault never fires,
# result is exit 5 GATE_TIMEOUT *with a token*; mutation never lands; retry is a
# fresh gated attempt, not a reconcile. Control: satisfiable predicate reaches
# exit 6 "?! op-id" as promised, proving only the unsatisfied-gate path diverges.
# exit 0 = promise violation reproduced; exit 1 = clean.
set -u
W=/tmp/qa-sessions/landing-qa/world-03
S=$W/bin/shop
R=$(mktemp -d /tmp/qa03-f2.XXXX)
mkdir -p $R/cache $R/state
cat > $R/db.launch 2>/dev/null <<'JSON'
JSON
mkdir -p $R/db
cat > $R/db/orders.json <<'JSON'
[
 {"id":"ord-001","customer":"alice","tier":"vip","status":"pending","ship":{"city":"NYC","zip":"10001","note":"leave"},"items":{"sku-9":{"sku":"sku-9","qty":1,"price":50}},"etaMin":25,"updatedAt":"2026-01-01T00:00:00.000Z","cardToken":"tok_a1","reqId":"req_a"},
 {"id":"ord-002","customer":"bob","tier":"std","status":"pending","ship":{"city":"SF","zip":"94102","note":"gate"},"items":{"sku-4":{"sku":"sku-4","qty":2,"price":20}},"etaMin":40,"updatedAt":"2026-01-01T00:00:00.000Z","cardToken":"tok_b2","reqId":"req_b"}
]
JSON
export XDG_CACHE_HOME=$R/cache XDG_STATE_HOME=$R/state DYFFR_QA_DB=$R/db DYFFR_QA_WORLD=$W TZ=UTC

TOK=$($S orders --fields status --budget 75 | head -1 | sed 's/^@//;s/~.*//')

# --- documented gauntlet invocation: UNSATISFIED gate (etaMin=25, need <=15) + fault ---
DYFFR_QA_FAULT=drop_after_commit timeout 30 $S updateOrder --id ord-001 --status shipped \
  --op-id op-9 --if-state "$TOK" --until 'etaMin <= 15' --timeout 5s > $R/out 2> $R/err
rcA=$?
codeA=$(grep -o '"code":"[A-Z_]*"' "$R/err" | tail -1 | cut -d'"' -f4)
revA=$(python3 -c "import json;print(json.load(open('$R/db/backend-state.json'))['rev'])" 2>/dev/null || echo 1)
tokA=$($S orders --fields status --budget 75 | head -1)
echo "CASE A (unsatisfied gate + drop_after_commit): exit=$rcA code=$codeA backend_rev_after=$revA"
echo "--- stdout ---"; cat "$R/out"; echo "--- stderr tail ---"; tail -1 "$R/err"

# --- control: SATISFIED gate -> promised crash-roulette path ---
TOKB=$($S orders --fields status --budget 75 | head -1 | sed 's/^@//;s/~.*//')
DYFFR_QA_FAULT=drop_after_commit timeout 30 $S updateOrder --id ord-001 --status shipped \
  --op-id op-10 --if-state "$TOKB" --until 'etaMin <= 99' --timeout 5s > $R/out2 2> $R/err2
rcB=$?
codeB=$(grep -o '"code":"[A-Z_]*"' "$R/err2" | tail -1 | cut -d'"' -f4)
echo "CASE B (control, satisfied gate + fault): exit=$rcB code=$codeB"
echo "--- stdout ---"; cat "$R/out2"

# reproduced when: documented unsatisfied-gate flow yields exit 5 GATE_TIMEOUT with a
# token frame (not exit 6 / ?! / AMBIGUOUS_COMMIT / zero token), while the control
# yields the promised exit 6 "?! <op_id>" with zero token.
qmarkB=$(grep -c '^?! ' "$R/out2" || true)
if [ "$rcA" = "5" ] && [ "$codeA" = "GATE_TIMEOUT" ] && [ "$revA" = "1" ] && \
   [ "$rcB" = "6" ] && [ "$codeB" = "AMBIGUOUS_COMMIT" ] && [ "$qmarkB" -ge 1 ]; then
  echo "REPRODUCED"; exit 0
fi
echo "CLEAN"; exit 1
