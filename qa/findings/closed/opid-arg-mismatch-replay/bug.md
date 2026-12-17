# BUG: `--op-id` replay ignores argument mismatch when expected CAS matches — silently returns cached COMMITTED frame (exit 0) for a *different* mutation intent

**Mission:** `e2e-wal-fault-reconcile` (agent slot 3-c)
**Surface:** `shop` CLI (`/tmp/qa-session/world/bin/shop`), preset `default`
**Severity:** Medium — idempotency-key misuse is silently reported as success
**Date:** 2026 session, verified twice against clean per-agent cache

## Doc expectation

`docs/dyffr.architecture.md` §P4.3 (Intent WAL):

> * Duplicate `--op-id` retry: `COMMITTED` returns cached post-state frame; `ABORTED` returns cached failure; ...

and §4 command axes — the Intent axis fingerprints the caller's intent. The implementation
already enforces an `OP_ID_CONFLICT` guard on intent mismatch (observed when the
`--if-state` CAS differs from the recorded one), which proves an intent-fingerprint check
exists. However, the fingerprint covers **only the expected CAS** — command **arguments and
target key are NOT fingerprinted**. A duplicate `--op-id` retry with identical CAS but a
completely different mutation payload (different `--city`, different `--id`) replays the
cached COMMITTED frame with **exit 0**, i.e. the caller is told their *new* intent succeeded
when in fact nothing was executed.

Note: no double-commit occurs (backend state is untouched — good), but the outcome
lattice reports `0 OK` for an intent that was never executed.

## Repro

```bash
export W=/tmp/qa-session/world
mkdir -p /tmp/qa-session/agents/3-c/cache /tmp/qa-session/agents/3-c/state
export CACHE=/tmp/qa-session/agents/3-c/cache
env XDG_CACHE_HOME="$CACHE" XDG_STATE_HOME=/tmp/qa-session/agents/3-c/state \
    DYFFR_QA_WORLD=$W DYFFR_QA_DB=$W/db DYFFR_QA_ENDPOINTS=$W/endpoints.json \
    bash -s <<'EOS'
shop() { env XDG_CACHE_HOME="$CACHE" XDG_STATE_HOME=/tmp/qa-session/agents/3-c/state \
  DYFFR_QA_WORLD=$W DYFFR_QA_DB=$W/db DYFFR_QA_ENDPOINTS=$W/endpoints.json \
  "$W/bin/shop" "$@"; }

TOK=$(shop orders --fields ship --budget 100 | head -1)
BASE=${TOK#@}; BASE=${BASE%%~*}          # e.g. YXNe5sS6/7_tDwEhj:v3
echo "BASE=$BASE"

# 1) Commit op-qa3c-a with --city QA3c-A on ord-002
shop updateOrder --id ord-002 --city QA3c-A --if-state "$BASE" --op-id op-qa3c-a
echo "EXIT=$?"                            # -> 0

# 2) Replay SAME --op-id, SAME --if-state CAS, DIFFERENT args (--city QA3c-B)
shop updateOrder --id ord-002 --city QA3c-B --if-state "$BASE" --op-id op-qa3c-a
echo "EXIT=$?"                            # -> 0  (should be OP_ID_CONFLICT / exit 1)

# 3) Actual state: still QA3c-A -> the QA3c-B intent was never executed
shop orders --fields ship --budget 100 --format json | \
  python3 -c "import json,sys; d=json.load(sys.stdin); print([(e['id'],e['ship']['city']) for e in d['entities'] if e['id']=='ord-002'])"
EOS
```

## Actual output (captured live)

```
BASE=YXNe5sS6/7_tDwEhj:v3
=== M1: commit op-qa3c-a with --city QA3c-A on ord-002 ===
@vnddb4ta:v4~h1
~ ord-002 /ship/city: "SF"→"QA3c-A"
EXIT=0
=== M2: replay SAME op-id, SAME if-state CAS, DIFFERENT args (--city QA3c-B) ===
@vnddb4ta:v4~h1
~ ord-002 /ship/city: "SF"→"QA3c-A"
EXIT=0
=== actual city ===
[('ord-002', 'QA3c-A')]
```

Same defect with a different **target key**: `updateOrder --id ord-004 ... --op-id op-r3`
(a op-id originally committed against `ord-003`) also returned the cached `ord-003`
frame with exit 0:

```
=== R4: same op-id op-r3, different TARGET id ===
@-hqCWMqN:v3~h1
~ ord-003 /status: "pending"→"packed"
EXIT=0
```

## Contrast (guard exists for CAS mismatch)

Retrying the same `--op-id` with a *different expected CAS* IS rejected:

```
$ shop updateOrder --id ord-002 --status canceled --if-state YXNe5sS6/5XML992E:v2 --op-id op-f1
# exit 1
# stderr: {"code":"OP_ID_CONFLICT","retryable":false,"hint":"op-id \"op-f1\" reused with mismatched expected CAS"}
```

So intent fingerprinting = `(op_id, expected_cas)` only; arguments/target are ignored.

## Expected

A duplicate `--op-id` whose arguments differ from the recorded intent should fail with
`OP_ID_CONFLICT` (exit 1), exactly like the CAS-mismatch path — not return a cached
`COMMITTED` frame with exit 0 that implies the new intent succeeded.

## Other Mission-1 probes that HELD (no bug)

* Missing `--op-id` on `updateOrder` → exit 1, `{"code":"MISSING_OP_ID",...}`. ✔
* `DYFFR_QA_FAULT=drop_after_commit` → exit 6, stdout exactly `?! op-f1` (zero token),
  stderr `{"code":"AMBIGUOUS_COMMIT",...,"op_id":"op-f1","hint":"reconcile or cold read"}`. ✔
  Backend commit did land (reconcile-able); identical `--op-id` retry → exit 0 cached
  post-state frame, no duplicate mutation. ✔
* `ABORTED` replay: identical retry returns the cached failure frame, no re-execution,
  no drift; different-CAS retry fails closed `OP_ID_CONFLICT` exit 1. ✔
* `--op-id` on read path writes no intent record (intent count unchanged) and no token
  mutation; reads reject it with exit 1 (strict-schema rejection; not reported as a bug
  since "Intent ∉ Read-Path" does not require acceptance). ✔
* No `tok_CANARY_99182` leak in fault stdout/stderr. ✔
