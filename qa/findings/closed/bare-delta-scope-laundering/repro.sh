#!/bin/bash
# Repro: bare-delta scope laundering (e2e-occ-viewsig-race + e2e-authz-tenant-isolation, slot b)
# Variant 1 (CLI): vip-filtered-scope token with Scope prefix stripped authorizes a write
#                  on a std-tier target in the unfiltered scope.
# Variant 2 (HTTP): staff-temp-1's token, scope-stripped, accepted under staff-temp-2/manager.
# Exits 0 when bug reproduced, 1 when clean.
set -u
W=${W:-/tmp/qa-session/world}
S=/tmp/qa-session/agents/b-repro
mkdir -p "$S/cache-bl" "$S/state-bl"
export XDG_CACHE_HOME="$S/cache-bl" XDG_STATE_HOME="$S/state-bl"
export DYFFR_QA_WORLD=$W DYFFR_QA_DB=$W/db DYFFR_QA_ENDPOINTS=$W/endpoints.json
SHOP="$W/bin/shop"
UNIQ() { echo "qa-bl-$(date +%s%N)-$RANDOM"; }
OK=0

# ---------- Variant 1: CLI filter-scope laundering ----------
for attempt in 1 2 3 4 5 6; do
  VT=$("$SHOP" orders --tier vip --format json 2>/dev/null | python3 -c "import json,sys;print(json.load(sys.stdin)['token'])" 2>/dev/null)
  [ -z "$VT" ] && continue
  case "$VT" in */*) BARE="${VT#*/}";; *) continue;; esac
  U=$(UNIQ)
  "$SHOP" updateOrder --id ord-002 --status shipped --if-state "$BARE" --op-id "$U" >"$S/bl.out" 2>"$S/bl.err"
  code=$?
  echo "[CLI attempt $attempt] vipTok=$VT bare=$BARE exit=$code $(head -c 90 "$S/bl.err")"
  if [ "$code" = "0" ]; then
    F=$("$SHOP" orders --fields status --budget 3 --after ord-001 2>/dev/null | sed -n '2p')
    echo "  final ord-002: $F"
    echo "REPRODUCED (CLI): scope-stripped vip-scope token authorized unfiltered-scope write on ord-002 (std tier)."
    OK=1; break
  fi
done

# ---------- Variant 2: HTTP cross-principal laundering ----------
mcp() { curl -s -m 10 -X POST "http://127.0.0.1:47101/mcp" -H 'content-type: application/json' \
  -H "x-staff-id: $1" -H "x-warehouse-role: $2" -d "$3"; }
for attempt in 1 2 3 4 5 6; do
  T1=$(mcp staff-temp-1 fulfillment '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"orders","arguments":{"_sync":{"fields":["id","status"]}}}}' \
       | python3 -c "import json,sys;print(json.load(sys.stdin)['result']['content'][0]['text'].splitlines()[0].lstrip('@'))" 2>/dev/null)
  [ -z "$T1" ] && continue
  case "$T1" in */*) BARE="${T1#*/}";; *) continue;; esac
  U=$(UNIQ)
  R=$(mcp staff-temp-2 manager "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"updateOrder\",\"arguments\":{\"id\":\"ord-003\",\"status\":\"shipped\",\"_sync\":{\"if_state\":\"$BARE\",\"op_id\":\"$U\"}}}}")
  OUTCOME=$(echo "$R" | python3 -c "import json,sys;r=json.load(sys.stdin)['result'];print('CONFLICT' if r.get('_meta',{}).get('outcome')=='CONFLICT' else 'ACCEPTED')" 2>/dev/null)
  echo "[HTTP attempt $attempt] P1tok=$T1 bare=$BARE P2(staff-temp-2/manager) -> $OUTCOME"
  if [ "$OUTCOME" = "ACCEPTED" ]; then
    F=$("$SHOP" orders --fields status --format json 2>/dev/null \
        | python3 -c "import json,sys;print([e['status'] for e in json.load(sys.stdin)['entities'] if e['id']=='ord-003'][0])" 2>/dev/null)
    echo "  persisted ord-003 status=$F (written by staff-temp-2 using staff-temp-1's minted precondition)"
    echo "REPRODUCED (HTTP): cross-principal bare-delta token bypassed SCOPE_MISMATCH; write persisted."
    OK=1; break
  fi
done

if [ "$OK" = "1" ]; then exit 0; fi
echo "CLEAN: bare-delta laundering did not reproduce."; exit 1
