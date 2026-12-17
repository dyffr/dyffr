#!/usr/bin/env bash
# pkg-standardschema-jsonschema-required repro
# exit 0 = reproduced (tsc-clean spec-conformant filters source -> runtime INVALID_POLICY exit 1)
# exit 1 = clean / could not reproduce
set -u
REPO=/home/z/my-project/dyffr-qa
WORK=$(mktemp -d /tmp/qa2b-repro-schema.XXXXXX)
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
cp -rL "$REPO/node_modules/typescript" node_modules/typescript

# 3. consumer: spec-conformant @standard-schema/v1 filters source (validate only, no jsonSchema)
cat > consumer.mjs <<'EOF'
import { dyffr } from '@dyffr/sdk';
import { serveCli } from '@dyffr/cli';

const specOnlyFilters = {
  '~standard': { version: 1, vendor: 'legacy-api', validate: (value) => ({ value }) },
};

const app = dyffr.app({ name: 'fleet', version: 1 })
  .authz(async () => ({ principal: 'a', scope: 't' }))
  .entity(dyffr.bind('nodes', { key: 'id' }, ['id', 'status']))
  .query('nodes', {
    filters: specOnlyFilters,
    fetch: async () => ({ entities: [{ id: 'n-01', status: 'degraded' }], cas: 'e1' }),
  });

const code = await serveCli(app, { argv: ['nodes'], isTty: false });
process.exit(code);
EOF
# typed variant for the tsc compile pass
cat > speconly.ts <<'EOF'
import { dyffr } from '@dyffr/sdk';
import type { EntityRecord } from '@dyffr/contracts';
import { serveCli } from '@dyffr/cli';

const specOnlyFilters = {
  '~standard': {
    version: 1 as const,
    vendor: 'legacy-api',
    validate: (value: unknown) => ({ value: (value ?? {}) as EntityRecord }),
  },
};

const app = dyffr.app({ name: 'fleet', version: 1 })
  .authz(async () => ({ principal: 'a', scope: 't' }))
  .entity(dyffr.bind('nodes', { key: 'id' }, ['id', 'status']))
  .query('nodes', {
    filters: specOnlyFilters,
    fetch: async () => ({ entities: [{ id: 'n-01', status: 'degraded' }], cas: 'e1' }),
  });

export async function main(): Promise<number> {
  return serveCli(app, { argv: ['nodes'], isTty: false });
}
EOF

# 4. TSC MUST ACCEPT (strict + bundler + exactOptionalPropertyTypes)
node node_modules/typescript/bin/tsc --strict --exactOptionalPropertyTypes \
  --noUncheckedIndexedAccess --module esnext --moduleResolution bundler \
  --target es2023 --noEmit speconly.ts
TSC=$?
if [ "$TSC" -ne 0 ]; then
  echo "TSC FAILED ($TSC) — compile no longer passes; premise stale"; exit 1
fi

# 5. RUNTIME MUST FAIL with INVALID_POLICY exit 1
OUT=$(bun consumer.mjs 2>&1); RC=$?
echo "$OUT"
if [ "$RC" -eq 1 ] && echo "$OUT" | grep -q '"code":"INVALID_POLICY"' && echo "$OUT" | grep -q 'Standard schema does not provide jsonSchema'; then
  echo "REPRODUCED: tsc exit 0 but runtime INVALID_POLICY exit 1"; exit 0
fi
echo "NOT REPRODUCED (runtime rc=$RC)"; exit 1
