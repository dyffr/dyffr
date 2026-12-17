#!/usr/bin/env bash
# pkg-cli-tty-ansi-never-emitted repro
# exit 0 = reproduced (TTY human table renders but contains zero ANSI escape bytes; renderer has no ANSI logic)
# exit 1 = clean / could not reproduce
set -u
REPO=/home/z/my-project/dyffr-qa
WORK=$(mktemp -d /tmp/qa2b-repro-ansi.XXXXXX)
trap 'rm -rf "$WORK"' EXIT

PKGS="contracts viewsig codec merkle store store-redis store-s3 wal gate cli mcp sdk"

# 1. pack published tarballs
mkdir -p "$WORK/tgzs" "$WORK/app"
cd "$REPO/packages" || exit 1
for p in $PKGS; do
  (cd "$p" && bun pm pack >/dev/null 2>&1)
  cp "$p/dyffr-$p-1.0.0.tgz" "$WORK/tgzs/" || exit 1
done

# 2. install into a consumer app
cd "$WORK/app" || exit 1
python3 - <<'PY'
import json
pkgs = "contracts viewsig codec merkle store store-redis store-s3 wal gate cli mcp sdk".split()
d = {"name": "consumer", "private": True, "type": "module",
     "dependencies": {f"@dyffr/{p}": f"file:../tgzs/dyffr-{p}-1.0.0.tgz" for p in pkgs}}
json.dump(d, open("package.json", "w"), indent=2)
PY
npm install --offline >/dev/null 2>&1 || exit 1

# 3. TTY render: serveCli with isTty:true must produce the human table
cat > tty.mjs <<'EOF'
import { dyffr } from '@dyffr/sdk';
import { createJsonSchema } from '@dyffr/codec';
import { serveCli } from '@dyffr/cli';

const app = dyffr.app({ name: 'fleet', version: 1 })
  .authz(async () => ({ principal: 'a', scope: 't' }))
  .entity(dyffr.bind('nodes', { key: 'id', volatile: ['tempC'], noise: ['traceId'] }, ['id','status','tempC','traceId']))
  .query('nodes', {
    filters: createJsonSchema({ type: 'object', properties: {}, required: [] }),
    fetch: async () => ({ entities: [{ id: 'n-01', status: 'degraded', tempC: 88, traceId: 'req_a81f' }], cas: 'e1' }),
  });

const code = await serveCli(app, { argv: ['nodes'], isTty: true });
process.stdout.write('EXIT:' + code + '\n');
EOF
OUT=$(bun tty.mjs 2>&1)
echo "$OUT"
echo "$OUT" | grep -q 'EXIT:0' || { echo "serveCli did not exit 0"; exit 1; }
echo "$OUT" | grep -q 'n-01' || { echo "human table missing"; exit 1; }

# 4. TTY frame must contain ZERO ANSI escape bytes despite documented "ANSI tables"
if printf '%s' "$OUT" | grep -q $'\x1b'; then
  echo "CLEAN: ANSI escapes now emitted on TTY"; exit 1
fi

# 5. renderer itself has no ANSI logic
if grep -q $'\x1b' node_modules/@dyffr/cli/dist/render.core.js 2>/dev/null; then
  echo "CLEAN: renderer now contains ANSI logic"; exit 1
fi
if grep -rl 'u001b\|\\x1b\|\\033' node_modules/@dyffr/cli/dist/ >/dev/null 2>&1; then
  echo "CLEAN: renderer now contains ANSI logic"; exit 1
fi

echo "REPRODUCED: TTY human table rendered with zero ANSI escape bytes; no ANSI logic in @dyffr/cli dist"
exit 0
