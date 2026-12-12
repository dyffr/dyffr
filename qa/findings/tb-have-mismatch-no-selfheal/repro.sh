#!/usr/bin/env bash
# tb-have-mismatch-no-selfheal: `--have <root>:<count>` attestation MISMATCH must force a
# Snapshot (self-heal) per dyffr.architecture.md §P4 "Conditional Sync & Compaction Self-Heal"
# ("--have ... mismatches the server-reconstructed prior rendered slice" -> Snapshot emitted)
# and dyffr.demo.md §6a ("--have dead0000:0" -> full snapshot). Observed: the server answers
# "=" (unchanged) for ANY --have value — wrong roots, wrong counts — on shop CLI and both
# HTTP MCP replicas. Caller transcripts that lose entities never re-heal.
set -u
set -a; source /home/z/my-project/qa-sessions/sdk-01-tarball-consumer-abuse/agents/01/env.sh; set +a

TOK=$(shop orders --format json 2>/dev/null | python3 -c "import json,sys; print(json.load(sys.stdin)['token'])")
[ -n "$TOK" ] || { echo "could not get token from shop CLI"; exit 2; }
echo "token: $TOK"

bug=0
for hv in "dead0000:0" "deadbeef:20" "00000000:1"; do
  out=$(shop orders --since "$TOK" --have "$hv" 2>/dev/null | head -1)
  echo "--have $hv -> $out"
  case "$out" in
    "="*) bug=1 ;;            # unchanged despite attestation mismatch = bug
    "@") echo "   (snapshot emitted — correct behavior)" ;;
    *) echo "   (other)" ;;
  esac
done

# HTTP MCP replica cross-check
U=$(python3 -c "import json; print(json.load(open('/home/z/my-project/qa-sessions/sdk-01-tarball-consumer-abuse/world/endpoints.json'))['http_urls'][0])")
out=$(curl -s -X POST "$U" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"orders\",\"arguments\":{\"_sync\":{\"since\":\"$TOK\",\"have\":\"dead0000:0\"}}}}" | python3 -c "import json,sys; print(json.load(sys.stdin)['result']['content'][0]['text'].split(chr(10))[0])")
echo "HTTP replica _sync.have dead0000:0 -> $out"
case "$out" in "="*) bug=1 ;; esac

if [ "$bug" -eq 1 ]; then
  echo "BUG REPRODUCED: --have attestation mismatch does not force Snapshot self-heal"
  exit 0
fi
echo "NOT REPRODUCED"
exit 1
