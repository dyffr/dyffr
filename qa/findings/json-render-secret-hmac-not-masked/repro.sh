#!/usr/bin/env bash
# exit 0 = bug reproduced (json emits hmac digest for secret field), 1 = clean
set -u
W=/tmp/qa-sessions/demo-qa/world-04
export XDG_CACHE_HOME=$W/xdg-cache XDG_STATE_HOME=$W/xdg-state DYFFR_QA_DB=$W/db TZ=UTC
SHOP=$W/bin/shop
[[ -x $SHOP ]] || { echo "ENV FAILURE"; exit 2; }
JSON=$($SHOP orders --format json 2>/dev/null)
TOKVAL=$(echo "$JSON" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d['entities'][0]['cardToken'])")
echo "json entities[0].cardToken = $TOKVAL"
HUMAN=$($SHOP orders --format human 2>/dev/null | sed -n '2p')
echo "human row 1 cardToken col  : $(echo "$HUMAN" | grep -o 'REDACTED\|hmac:[A-Za-z0-9_-]*' | head -1)"
if [[ "$TOKVAL" == hmac:* ]]; then echo "BUG: pi_render JSON exposes deterministic HMAC digest instead of Masked"; exit 0; fi
if [[ "$TOKVAL" == *REDACTED* ]]; then echo "RESULT: clean"; exit 1; fi
echo "RESULT: inconclusive ($TOKVAL)"; exit 1
