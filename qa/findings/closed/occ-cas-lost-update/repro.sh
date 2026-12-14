#!/bin/bash
# Repro: OCC CAS lost updates (e2e-occ-viewsig-race, slot b)
# Violation 1: two concurrent CLI writers with identical --if-state both exit 0.
# Violation 2: HTTP write with a token minted before an intervening committed CLI
#              write succeeds -> cross-surface lost update.
# Self-contained: sets up its own XDG cache. Exits 0 when bug reproduced, 1 when clean.
set -u
W=${W:-/tmp/qa-session/world}
S=/tmp/qa-session/agents/b-repro
mkdir -p "$S/cache" "$S/state" "$S/work"
export XDG_CACHE_HOME="$S/cache" XDG_STATE_HOME="$S/state"
export DYFFR_QA_WORLD=$W DYFFR_QA_DB=$W/db DYFFR_QA_ENDPOINTS=$W/endpoints.json
SHOP="$W/bin/shop"
TOKJ() { "$SHOP" orders "$@" --format json 2>/dev/null | python3 -c "import json,sys;print(json.load(sys.stdin)['token'])"; }
UNIQ() { echo "qa-repro-$(date +%s%N)-$RANDOM"; }

# ---------- Violation 1: concurrent CLI writers, same if-state ----------
for attempt in 1 2 3 4 5; do
  TOK=$(TOKJ --fields id,status)
  [ -z "$TOK" ] && continue
  U=$(UNIQ)
  ( "$SHOP" updateOrder --id ord-002 --status packed  --if-state "$TOK" --op-id "$U-A" >"$S/work/A.out" 2>"$S/work/A.err"; echo $? >"$S/work/A.code" ) &
  ( "$SHOP" updateOrder --id ord-002 --status shipped --if-state "$TOK" --op-id "$U-B" >"$S/work/B.out" 2>"$S/work/B.err"; echo $? >"$S/work/B.code" ) &
  wait
  AC=$(cat "$S/work/A.code"); BC=$(cat "$S/work/B.code")
  echo "[V1 attempt $attempt] shared=$TOK A=$AC B=$BC"
  if [ "$AC" = "0" ] && [ "$BC" = "0" ]; then
    echo "REPRODUCED V1: both concurrent writers exited 0 with identical --if-state (second must be CAS_CONFLICT exit 4)."
    echo "A.frame: $(head -c 60 "$S/work/A.out")"
    echo "B.frame: $(head -c 60 "$S/work/B.out")"
    echo "final  : $("$SHOP" orders --fields status --budget 3 --after ord-001 | sed -n '2p')"
    V1=1; break
  fi
done
V1=${V1:-0}

# ---------- Violation 2: cross-surface stale-token lost update ----------
V2=0
mcp() { curl -s -m 10 -X POST "http://127.0.0.1:47100/mcp" -H 'content-type: application/json' \
  -H 'x-staff-id: staff-default' -H 'x-warehouse-role: fulfillment' -d "$1"; }
for attempt in 1 2 3 4 5 6; do
  TOKH=$(mcp '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"orders","arguments":{"_sync":{"fields":["id","status"]}}}}' \
        | python3 -c "import json,sys;print(json.load(sys.stdin)['result']['content'][0]['text'].splitlines()[0].lstrip('@'))" 2>/dev/null)
  [ -z "$TOKH" ] && continue
  CTOK=$(TOKJ --fields id,status); [ -z "$CTOK" ] && continue
  U=$(UNIQ)
  # intervening committed CLI write: spam-04 -> shipped
  "$SHOP" updateOrder --id spam-04 --status shipped --if-state "$CTOK" --op-id "$U-cli" >/dev/null 2>&1 || continue
  # HTTP write with the token minted BEFORE the CLI commit: spam-04 -> canceled
  RES=$(mcp "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"updateOrder\",\"arguments\":{\"id\":\"spam-04\",\"status\":\"canceled\",\"_sync\":{\"if_state\":\"$TOKH\",\"op_id\":\"$U-http\"}}}}")
  CONF=$(echo "$RES" | python3 -c "import json,sys;r=json.load(sys.stdin)['result'];print('CONFLICT' if r.get('_meta',{}).get('outcome')=='CONFLICT' else 'OK')" 2>/dev/null)
  FINAL=$("$SHOP" orders --fields status --format json 2>/dev/null | python3 -c "import json,sys;print([e['status'] for e in json.load(sys.stdin)['entities'] if e['id']=='spam-04'][0])" 2>/dev/null)
  echo "[V2 attempt $attempt] httpTok=$TOKH cliCommitted=shipped http=$CONF final=$FINAL"
  if [ "$CONF" = "OK" ]; then
    echo "REPRODUCED V2: HTTP accepted a precondition minted before an intervening committed CLI write (lost update, final=$FINAL)."
    V2=1; break
  fi
done

if [ "$V1" = "1" ] || [ "$V2" = "1" ]; then exit 0; fi
echo "CLEAN: no lost update reproduced."; exit 1
