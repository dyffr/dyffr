#!/usr/bin/env bash
# tb-dts-node16-resolution: shipped .d.ts entrypoints use extensionless relative imports
# ("./merkle.types", "./cache/ring.types", ...) which fail TS2307 under
# moduleResolution "node16"/"nodenext". A consumer cannot typecheck these packages
# with ESM-correct node16 settings, even though the same code typechecks with
# "bundler" resolution.
set -u
WORK=/home/z/my-project/qa-sessions/sdk-01-tarball-consumer-abuse/agents/01/work
cd "$WORK" || exit 2
TSC=/home/z/my-project/dyffr/node_modules/.bin/tsc
[ -x "$TSC" ] || TSC=$(command -v tsc)

mkdir -p "$WORK/consumer"
cat > "$WORK/consumer/node16-only.ts" <<'EOF'
import { parseToken } from "@dyffr/viewsig";
import { buildMerkleTrie } from "@dyffr/merkle";
import { createCodec } from "@dyffr/codec";
import { dyffr } from "@dyffr/sdk";
void [parseToken, buildMerkleTrie, createCodec, dyffr];
EOF
cat > "$WORK/consumer/tsconfig.node16.json" <<'EOF'
{
  "compilerOptions": {
    "strict": true, "noEmit": true, "skipLibCheck": false,
    "module": "node16", "moduleResolution": "node16",
    "target": "es2022", "lib": ["es2023"]
  },
  "include": ["node16-only.ts"]
}
EOF
out=$("$TSC" -p "$WORK/consumer/tsconfig.node16.json" 2>&1)
echo "$out" | head -12
if echo "$out" | grep -qE "TS2307.*Cannot find module '\./"; then
  echo "BUG REPRODUCED: extensionless d.ts relative imports fail TS2307 under node16 resolution"
  exit 0
fi
echo "NOT REPRODUCED"
exit 1
