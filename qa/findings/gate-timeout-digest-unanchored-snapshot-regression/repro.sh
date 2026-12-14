#!/usr/bin/env bash
# exit 0 = bug reproduced, 1 = clean. Standalone; sets its own env from W path.
set -u
W=${QA_WORLD:-/tmp/qa-sessions/landing-qa/world-05}
export XDG_CACHE_HOME="$W/xdg-cache" XDG_STATE_HOME="$W/xdg-state" DYFFR_QA_DB="$W/db" DYFFR_QA_WORLD="$W" TZ=UTC
export PATH=/usr/bin:/bin
SHOP="$W/bin/shop"
fail(){ echo "NOT REPRODUCED: $1"; exit 1; }

# 1. canonical anchor (digest of live unchanged backend at current CAS)
REAL=$("$SHOP" orders 2>/dev/null | head -1 | sed 's/^@//; s/~.*//')
[ -n "$REAL" ] || fail "could not read canonical anchor"

# 2. gated mutation, unsatisfiable predicate, 2s timeout -> exit 5 + Latest Observed Frame
OUT=$("$SHOP" updateOrder --id ord-003 --status canceled --if-state "$REAL" \
      --op-id "gt-digest-$$" --until 'etaMin <= 0' --timeout 2s 2>/dev/null); RC=$?
[ "$RC" = "5" ] || fail "expected exit 5 (GATE_TIMEOUT), got $RC"
GT=$(printf '%s' "$OUT" | head -1 | sed 's/^@//; s/~.*//')
[ -n "$GT" ] || fail "no frame on stdout at exit 5"

# 3. backend must be unchanged (gate blocks commit) -> honest anchor still polls '='
EQ=$("$SHOP" orders --since "$REAL" 2>/dev/null | head -1)
[ "$EQ" = "=" ] || fail "backend drifted during test (poll gave '$EQ')"
[ "$GT" != "$REAL" ] || fail "gate-timeout digest equals canonical digest (no bug)"

# 4. one real upstream change (warehouse-tablet actor): ord-004 city + rev bump
# 4. one real upstream change (warehouse-tablet actor): committed CLI mutation bumps CAS
"$SHOP" updateOrder --id ord-004 --status packed --op-id "tab-$$" --if-state "$REAL" >/dev/null 2>&1

# 5. poll from gate-timeout anchor -> expect FULL snapshot (>=20 '+' lines); honest anchor -> delta
GT_PLUS=$("$SHOP" orders --since "$GT" 2>/dev/null | grep -c '^+ ')
REAL_TILDE=$("$SHOP" orders --since "$REAL" 2>/dev/null | grep -c '^~ ')
GT_BYTES=$("$SHOP" orders --since "$GT" 2>/dev/null | wc -c)
if [ "$GT_PLUS" -ge 20 ] && [ "$REAL_TILDE" -ge 1 ]; then
  echo "REPRODUCED: gate-timeout anchor '$GT' forced full snapshot (${GT_PLUS} '+ ' entities, ${GT_BYTES} bytes) while canonical anchor '$REAL' emitted delta (${REAL_TILDE} '~' ops)"
  exit 0
fi
fail "snapshot_plus=$GT_PLUS honest_delta=$REAL_TILDE"
