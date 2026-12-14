#!/bin/bash
# wal-intent-bin-magic-dyfi-divergence
# Spec: docs/dyffr.architecture.md:118 — every .bin record in the P3 store tree
# (`states/` AND `intents/`) uses header magic "DYFR".
# Observed: @dyffr/wal intent records carry magic "DYFI".
# exit 0 = reproduced (divergence present); exit 1 = clean; exit 2 = harness failure.
set -uo pipefail
REPO=/home/z/my-project/dyffr-qa
WORK=/tmp/qa2d-repro-walmagic
rm -rf "$WORK"; mkdir -p "$WORK/tgzs" "$WORK/app"

cd "$REPO/packages" || exit 2
for p in contracts viewsig codec merkle store store-redis store-s3 wal gate cli mcp sdk; do
  (cd "$p" && bun pm pack >/dev/null 2>&1)
  cp "$p/dyffr-$p-1.0.0.tgz" "$WORK/tgzs/" || { echo "pack failed: $p"; exit 2; }
done

cat > "$WORK/app/package.json" <<EOF
{
  "name": "repro-walmagic", "version": "1.0.0", "type": "module",
  "dependencies": {
    "@dyffr/store": "file:$WORK/tgzs/dyffr-store-1.0.0.tgz",
    "@dyffr/wal": "file:$WORK/tgzs/dyffr-wal-1.0.0.tgz",
    "@dyffr/contracts": "file:$WORK/tgzs/dyffr-contracts-1.0.0.tgz"
  },
  "overrides": {
    "@dyffr/store": "file:$WORK/tgzs/dyffr-store-1.0.0.tgz",
    "@dyffr/wal": "file:$WORK/tgzs/dyffr-wal-1.0.0.tgz",
    "@dyffr/contracts": "file:$WORK/tgzs/dyffr-contracts-1.0.0.tgz"
  }
}
EOF

cat > "$WORK/app/main.ts" <<'EOF'
import { createFsStore } from "@dyffr/store";
import { createIntentWal } from "@dyffr/wal";

// 1. produce an intent record via the documented IntentWAL contract
const store = createFsStore({ binName: "reproapp" });
const wal = createIntentWal({});
const res = await wal.run({
  store: store.intents!,
  scope: "s",
  opId: "op-1",
  expectedCas: "1",
  execute: async () => ({ kind: "cas_conflict", actualCas: "2" }), // -> ABORTED record
  reconcile: async () => null,
});
console.log("wal status:", res.status);

// 2. produce a baseline state record via the same store bundle
const digestBytes = crypto.getRandomValues(new Uint8Array(16));
const digest = Buffer.from(digestBytes).toString("base64url");
await store.baselines.putBaseline({ protocolVer: 1, scope: "s", stateDigest: digest, cas: "1", entities: [] });
console.log("digest:", digest);
EOF

cd "$WORK/app" && npm install --offline >/dev/null 2>&1 || { echo "npm install failed"; exit 2; }

export XDG_CACHE_HOME="$WORK/cache"
bun main.ts || { echo "app run failed"; exit 2; }

INT=$(find "$WORK/cache" -path '*intents/1/s/op-1.bin' | head -1)
ST=$(find "$WORK/cache" -path '*states/1/s/*.bin' | head -1)
[ -n "$INT" ] && [ -n "$ST" ] || { echo "artifacts not found"; exit 2; }

INT_MAGIC=$(head -c 4 "$INT")
ST_MAGIC=$(head -c 4 "$ST")
INT_PERMS=$(stat -c '%a' "$INT")
ST_PERMS=$(stat -c '%a' "$ST")
echo "intent .bin magic : $INT_MAGIC ($INT)"
echo "state  .bin magic : $ST_MAGIC ($ST)"
echo "modes: intent=$INT_PERMS state=$ST_PERMS"

# divergence check: spec promises "DYFR" for the .bin record header (architecture.md:118)
# covering the whole dyffr/ tree incl. intents/<OpID>.bin (lines 110-115).
# The engine itself uses "DYFR" for states records -> the DYFI intent magic is a
# divergence, not a global doc typo.
if [ "$INT_MAGIC" = "DYFI" ] && [ "$ST_MAGIC" = "DYFR" ]; then
  echo "REPRODUCED: intent record magic is 'DYFI', spec promises 'DYFR'"
  exit 0
fi
echo "CLEAN"
exit 1
