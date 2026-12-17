#!/usr/bin/env bash
# tb-memorybaselinering-doc-api-mismatch: dyffr.demo.md §4 and dyffr.architecture.md §2/P2
# document `import { ..., MemoryBaselineRing } from "@dyffr/codec"` and
# `new MemoryBaselineRing({ maxEntriesPerScope: 8 })`. The tarball exports only the
# factory createMemoryBaselineRing; the class value does not exist.
set -u
WORK=/home/z/my-project/qa-sessions/sdk-01-tarball-consumer-abuse/agents/01/work
cd "$WORK" || exit 2
set -a; source /home/z/my-project/qa-sessions/sdk-01-tarball-consumer-abuse/agents/01/env.sh; set +a

out=$(bun -e "const m = await import('@dyffr/codec'); console.log('MemoryBaselineRing =', String(m.MemoryBaselineRing)); console.log('createMemoryBaselineRing =', String(typeof m.createMemoryBaselineRing));" 2>&1)
echo "$out"
if echo "$out" | grep -q "MemoryBaselineRing = undefined" && echo "$out" | grep -q "createMemoryBaselineRing = function"; then
  echo "BUG REPRODUCED: documented class MemoryBaselineRing is not exported by @dyffr/codec"
  exit 0
fi
echo "NOT REPRODUCED"
exit 1
