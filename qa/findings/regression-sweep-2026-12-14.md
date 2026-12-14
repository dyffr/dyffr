REGRESSION SWEEP — agent slot 01 (Task 3-a), world e2e-pub-mxmn4tt8
Totals: 25 findings tested | 2 REPRODUCED | 22 FIXED | 1 ERROR (unrunnable harness) | 0 new findings filed
Notes: (1) tb-empty-dist-bundles: dist shells are now real code; the 5 remaining Node-ESM failures
(@dyffr/store,store-redis,store-s3,gate,sdk via store/dist/lock.core.js `import {FFIType,dlopen} from "bun:ffi"`)
are DOC-CONFORMANT: dyffr.project-structure.md:239 explicitly scopes "default"/Node-consumer support to
@dyffr/{contracts,viewsig,codec,merkle,cli} and declares the store/gate/sdk family Bun-runtime-required —
so no new finding filed (doc contradiction vs original bug.md premise noted). (2) hb-sqlite repro script
HANGS against the fixed binary (step-1 expects exit-on-stdin-EOF; fixed binary stays alive serving HTTP);
verdict from manual probes (stdout `{"listening":...}`, HTTP initialize -> 200). (3) sp-mcp-opid-replay-no-guard
exits 2 (its "replay rejected" assert) = effectively clean; replay now rejected with outcome ERROR.
(4) Port-hardcoded repros (47100/47101) were run from adapted copies in ~/work-adapted/ pointing at the live
replicas 34959/45851; tb-* ran from adapted copies against npm-pack tarballs (bun install --offline + overrides.json).
Race repros ran 3x: viewsig 3/3 REPRODUCED; bare-delta 0/3; occ-cas 0/3.

bare-delta-scope-laundering | FIXED | adapted repro (47101->45851) 3x: CLI 0 hits, HTTP cross-principal bare token -> CONFLICT all 6 attempts x3, exit 1 ("CLEAN: bare-delta laundering did not reproduce")
bulk-tombstone-collapse-missing | FIXED | 2 runs exit 1: `- spam-* (16)` collapsed tombstone emitted after 16-purge 0-survivor delta poll ("CLEAN: bulk collapse emitted")
df-mcp-uncaught-driver-store-500 | ERROR | unrunnable: repro requires private failover harness (scripts/launch.sh + fault-inject server :7811 + ephemeral RESP/S3) from deleted session dir /home/z/my-project/qa-sessions/sdk-02-*/agents/02/work; no equivalent fault-injection surface exists in this world
have-self-heal-cas-shortcut | FIXED | 2 runs exit 1: `--since $T0 --have dead0000:0` emits full Snapshot @YXNe5sS6/...~fgAA + `+ ord-001..004` ("CLEAN: snapshot self-heal emitted")
hb-sqlite-mcp-http-silent-noop | FIXED | repro.sh hangs at step-1 (binary no longer exits on stdin EOF); manual probe: `stateful-sqlite mcp --http --port $PORT </dev/null` prints `{"listening":"http://127.0.0.1:<port>/mcp"}` and POST initialize -> HTTP 200 serverInfo stateful-sqlite
intent-filename-poisoning | FIXED | 2 runs exit 1: forged COMMITTED record under foreign op-id filename -> exit 6 AMBIGUOUS_COMMIT fail-closed (no silent replay); foreign-ver record also exit 6
mcp-gate-progress-heartbeats-missing | FIXED | 2 runs exit 1: gated call (until etaMin<=0, 4s) ends GATE_TIMEOUT with 6 `notifications/progress` lines on stdio stdout
mcp-http-replica-desync | FIXED | adapted repro exit 1: write ord-004 shipped via replica 45851 -> cold read via 34959 (x2) shows status="shipped" same token/CAS ("clean: replica A sees B's committed write")
occ-cas-lost-update | FIXED | adapted repro 3x exit 1: V1 concurrent same-if-state writers -> exactly one exit 0, other exit 4; V2 HTTP stale-precondition -> outcome CONFLICT, final=shipped, 6/6 attempts x3
opid-arg-mismatch-replay | FIXED | 2 runs exit 1: replay same op-id + same CAS + different --city -> exit 1 {"code":"OP_ID_CONFLICT","hint":"...mismatched command arguments"}; backend city unchanged
progress-fd-ebadf-crash | FIXED | 2 runs exit 1: `--progress-fd 99` -> stderr structured {"code":"INVALID_FLAG","hint":"Progress fd 99 is not an open file descriptor"}, no Bun EBADF dump
repair-token-full-anchor | FIXED | 2 runs exit 1: after `--repair ord-001`, `--since <repair-token>` re-sends `+ ord-002..004` ("CLEAN: non-repaired entities re-sent")
sp-mcp-jsonrpc-version-unvalidated | FIXED | 2 runs exit 1 (adapted A=live endpoint): jsonrpc:"1.0" tools/call -> {"code":-32600,"message":"Invalid Request"}
sp-mcp-opid-replay-no-guard | FIXED | adapted repro (W=live world, A=34959) 2x exit 2 = replay of committed op_id with different args rejected {"outcome":"ERROR","retryable":false} instead of cached success frame
sp-sync-budget-unsafe-integers | FIXED | 2 runs exit 1 (A=live endpoint): budget 1152921504606847000 and 1e308 -> isError:true INVALID_SYNC_ARG "_sync.budget must be positive integer"
stateful-sqlite-stateless-txrev-bypass | FIXED | run1 exit 1: commit task-1 v2 persists to fresh invocation (db/stateful-sqlite.db present), stale v1 token -> exit 4 CAS_CONFLICT; run2 "world contended" because state now persists (fix artifact)
tb-dts-node16-resolution | FIXED | adapted (work dir + npm-pack + type:module) 2x exit 1: tsc -p node16 consumer -> 0 errors, no TS2307 (d.ts relative imports now .js-suffixed)
tb-empty-dist-bundles | FIXED | adapted (npm-pack tarballs): 5/12 still fail under Node ESM but failures are now `bun:`-scheme imports (store/dist/lock.core.js:1 `bun:ffi`) in packages the docs (project-structure.md:239) declare Bun-runtime-required; the original empty-export-shell defect is gone (merkle/dist/index.js now `export {...} from "./merkle.wire.js"`; contracts/viewsig/codec/merkle/wal/cli import OK) — doc-scoped verdict FIXED, script's exit 0 is a false positive vs current docs
tb-fields-null-typeerror | FIXED | 2 runs exit 1: codec view.fields:null -> typed `CodecError: view.fields must be an array of field paths` (normalizeViewFields validates), no raw TypeError
tb-have-mismatch-no-selfheal | FIXED | 2 runs exit 1 (adapted live endpoints): --have dead0000:0 / deadbeef:20 / 00000000:1 -> full Snapshot `@.../...:v74` (header+entities) on CLI and HTTP replica
tb-memorybaselinering-doc-api-mismatch | FIXED | 2 runs exit 1: `m.MemoryBaselineRing` is now a class value export (String() prints class source) alongside factory createMemoryBaselineRing
viewsig-forged-trailer-bypass | REPRODUCED | adapted none needed (W=$QA_WORLD_DIR), 3/3 runs exit 0: V1 forged `c<CutKey>` cache-hit, V2 forged cut on cache-miss, V3 trailer-less token after masked+windowed read — all mutate never-transmitted spam-16 exit 0 (e.g. run1: honest=...:v23~fwAA,cord-001 forged=...:v23~fwAA,cspam-16 exit=0)
window-delta-stale-upstream | REPRODUCED | 2/2 runs exit 0: after upstream orders.json edit (ord-001 pending->packed, in-window) + rev-bump-free CAS match, `--since` poll returns bare `=` — stale since-State header, no `~ ord-001 /status:` transition (run2 identical: baseline v4O3NN7i:v1~f0AA,cord-002 -> `=`)
window-reveal-displacement | FIXED | 2 runs exit 1: ord-001z entering window renders `> ord-001z items={...} ...` (not `+`), displacement `< 1` correct ("reveal line OK / CLEAN")
windowed-unchanged-hop-frame | FIXED | 2 runs exit 1: no-op CAS rotation under windowed read -> `=:v2` (2 tokens, no hop, no spurious `< N>`)
