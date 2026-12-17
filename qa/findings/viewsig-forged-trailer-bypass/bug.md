# BUG: ViewSig guards (HIDDEN_TARGET / FIELD_MASKED) are bypassed by caller-crafted ViewSig trailers — claimed bounds/bitset are trusted over the actually-transmitted view

**Mission:** e2e-occ-viewsig-race (slot b, Task 3-b)
**Surfaces:** shop CLI (`/tmp/qa-session/world/bin/shop`) — write-precondition path (`--if-state` + ViewSig trailer)
**Severity:** critical — a caller who has only ever received a masked, truncated window can mutate entities and fields that were never transmitted to it.

## Doc expectation

- `docs/dyffr.demo.md` Turn 4a: mutating a target outside the caller's ViewSig window must fail with `exit 4`, stdout empty, `{"code":"HIDDEN_TARGET","retryable":true,...}`.
- `docs/dyffr.architecture.md` §"Mutation Gate / Scope-Visibility Check": "`assertVisibility ... (FIELD_MASKED / HIDDEN_TARGET)`"; and on cache miss: "`driver.fetch({ filters, keys: [targetKey, afterKey?, cutKey?] })` verifies `actualCas == expectedCas` and confirms every declared `afterKey`/`cutKey`/`targetKey` is present and **in bounds**, **failing closed (`CAS_CONFLICT` / `HIDDEN_TARGET`) if any bound key is missing or out of range**."
- The `ViewSig` trailer documents what the caller actually received (`f<Fields>` bitset, `a<AfterKey>`/`c<CutKey>` window); the guard's purpose is to reject writes whose target/fields were never visible to the caller.

## Actual behavior — four bypass variants, all exit 0

### V1: forged `c<CutKey>` on cache HIT — HIDDEN_TARGET bypass

Warm read renders a window with true cut `cord-002` (`...~fwAA,cord-002`; `ord-004` never transmitted). Taking the same `Scope/State:CAS` but claiming `cspam-16`:

```
$ shop orders --fields status,ship --budget 75 >/dev/null      # warm, header ~fwAA,cord-002
$ shop updateOrder --id ord-004 --status canceled \
    --if-state "YXNe5sS6/wSUmeN5U:v3~fwAA,cspam-16" --op-id qa-m1-e
@YXNe5sS6/CD1giHIS:v4
+ ord-001 ...
+ ord-004 ... status="canceled"        <-- mutated
exit=0
```

Expected: `exit 4 HIDDEN_TARGET` (target outside the transmitted window). The stored baseline's actual viewSig is never cross-checked against the claimed trailer.

### V2: forged `c<CutKey>` on cache MISS (fresh XDG cache) — fail-closed bound verification does not fire

True window cut was `cord-001` (`--budget 5` read). With an empty cache, declaring `cspam-16`:

```
$ XDG_CACHE_HOME=<fresh> shop updateOrder --id ord-004 --status shipped \
    --if-state "YXNe5sS6/W41ThPTT:v4~fwAA,cspam-16" --op-id qa-m1-g
@YXNe5sS6/OOEpWH_G:v5
...
exit=0
```

Expected per spec: cache-miss path must verify declared bounds are "present and in bounds" and fail closed — a declared cut key far beyond the transmitted slice is out of range. Control: a *nonexistent* bound key is rejected (`czzz-999` → `CAS_CONFLICT` with `expected=actual=v4`), so bound verification exists but accepts any *real* key, however far out of the transmitted window.

### V3: forged `f<Fields>` bitset — FIELD_MASKED bypass

A status-only read yields `~fgAA,cord-002` (items masked). Swapping in the `status,items` bitset `fkAA` while keeping the same `State:CAS`:

```
$ shop updateOrder --id ord-003 --add-sku sku-7 --qty 1 \
    --if-state "YXNe5sS6/HFLsowF8:v4~fkAA" --op-id qa-m1-j
exit=0
```

Control (honest trailer): same mutation with `~fwAA` correctly fails with `{"code":"FIELD_MASKED",...,"hint":"Field \"items\" masked by ViewSig fwAA"}` (exit 4).

### V4: bare token with NO ViewSig trailer after a masked+windowed-only read — both guards bypassed at once

Caller has only ever received `~fgAA,cord-002` (status-only, window `(…, cord-002]`, `spam-16` never transmitted). Dropping the trailer entirely:

```
$ shop updateOrder --id spam-16 --status canceled --if-state "YXNe5sS6/dJv5FQm3:v5" --op-id qa-m1-k
@w4QkM2xr:v6~h1
~ spam-16 /status: "pending"→"canceled"
exit=0
```

The server treats a trailer-less token as "unmasked, page-start, untruncated" without verifying the caller ever received such a view, so the token minted from a masked, truncated read authorizes an unmasked, unwindowed write.

## Root cause (blackbox)

The write precondition trusts the *caller-supplied* `ViewSig` trailer (bounds + field bitset + presence) instead of the viewSig actually recorded with the cached baseline for `(Scope, State)` (cache hit), and on cache miss the bound check only verifies key *existence*, not that the declared window matches any actually-transmitted slice.

Related (same root, cross-scope): see `../bare-delta-scope-laundering/`.

## Repro

`repro.sh` (self-contained, fresh XDG cache per run; retry loop re-captures fresh tokens since world state is shared). Exits 0 when any variant reproduces, 1 when clean.
