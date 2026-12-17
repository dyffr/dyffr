#!/usr/bin/env bash
# tb-empty-dist-bundles: every packed @dyffr/* tarball ships a dist/index.js that is an
# empty `export { ... }` shell — no definitions — so ALL non-bun ESM consumers crash.
# Doc expectation: dyffr.project-structure.md §"Conditional exports": `"default"` resolves
# compiled JS + .d.ts "for external Node consumers".
# This script exits 0 when the bug is reproduced (>= 1 package fails to import in Node).
set -u
WORK=/home/z/my-project/qa-sessions/sdk-01-tarball-consumer-abuse/agents/01/work
cd "$WORK" || exit 2
[ -d node_modules/@dyffr/sdk ] || bun install --offline >/dev/null 2>&1 || npm install --offline >/dev/null 2>&1

fails=0; total=0
for p in contracts viewsig codec merkle store store-redis store-s3 wal gate cli mcp sdk; do
  total=$((total+1))
  err=$(node -e "import('@dyffr/$p').then(()=>console.log('OK')).catch(e=>{console.error('FAIL: '+e.message); process.exit(1)})" 2>&1)
  rc=$?
  echo "@dyffr/$p -> $err"
  [ $rc -ne 0 ] && fails=$((fails+1))
done

# Show the root cause: the bundle contains exports but zero function bodies
echo "--- merkle/dist/index.js (root cause) ---"
cat "$WORK/node_modules/@dyffr/merkle/dist/index.js"

if [ "$fails" -gt 0 ]; then
  echo "BUG REPRODUCED: $fails/$total @dyffr packages fail to import under Node ESM"
  exit 0
fi
echo "NOT REPRODUCED: all packages imported"
exit 1
