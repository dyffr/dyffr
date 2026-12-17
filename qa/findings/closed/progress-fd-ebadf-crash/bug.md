# BUG: `--progress-fd <valid-but-unopened fd>` crashes with raw Bun EBADF stack dump on stderr instead of a structured JSON error

**Mission:** `e2e-gate-cel-stampede` (agent slot 3-c)
**Surface:** `shop` CLI (`/tmp/qa-session/world/bin/shop`), preset `default`
**Severity:** Low/Medium — violates Strict Channel Isolation (`stderr` must carry *structured JSON errors* only); leaks runtime internals (bundled source lines, function names, Bun runtime version/paths) on the control channel.

## Doc expectation

`docs/dyffr.architecture.md` §5.1 (CLI Adapter — Strict Channel Isolation):

> * `stderr`: Structured JSON errors, OTel `TRACEPARENT` logs, and `--until` progress heartbeats (or `--progress-fd`).

and §P4 Gate accepts `--progress-fd <fd>` as a caller-supplied file descriptor. An fd that
is a *valid positive integer ≥ 3* but not actually open in the calling process must be
rejected with a typed structured error (like the neighboring `INVALID_FLAG` checks for
fd `0/1/2` and non-integers do), not by an uncaught `writeSync` exception.

## Repro

```bash
export W=/tmp/qa-session/world
CACHE=/tmp/qa-session/agents/3-c/cache STATE=/tmp/qa-session/agents/3-c/state
env XDG_CACHE_HOME=$CACHE XDG_STATE_HOME=$STATE \
  DYFFR_QA_WORLD=$W DYFFR_QA_DB=$W/db DYFFR_QA_ENDPOINTS=$W/endpoints.json \
  bash -s <<'EOS'
shop() { env XDG_CACHE_HOME=$CACHE XDG_STATE_HOME=$STATE \
  DYFFR_QA_WORLD=$W DYFFR_QA_DB=$W/db DYFFR_QA_ENDPOINTS=$W/endpoints.json \
  "$W/bin/shop" "$@"; }
BASE=$(shop orders --budget 100 2>/dev/null | head -1 | sed 's/^@//;s/~.*//')
shop updateOrder --id ord-002 --city EBADF1 --if-state "$BASE" --op-id op-ebadf-$$ \
  --until 'etaMin <= 0' --timeout 2s --progress-fd 99 > /tmp/out.$$ 2> /tmp/err.$$
echo "EXIT=$?"
EOS
cat /tmp/err.$$   # raw Bun crash dump, NOT structured JSON
```

## Actual output (captured live, `--progress-fd 99`, exit 1)

```
835 | }
836 | function writeProgressHeartbeatCore(event, options) {
837 |   const line = `${JSON.stringify({ ...event, trace_id: options?.traceParent })}
838 | `;
839 |   const fd = options?.progressFd;
840 |     writeSync(fd, line);
                   ^
EBADF: bad file descriptor, write
      fd: 99,
 syscall: "write",
   errno: -9,
    code: "EBADF"

      at writeProgressHeartbeatCore (/$bunfs/root/shop:840:14)
      at waitForGateCore (/$bunfs/root/shop:5012:25)
      at async runGateStep (/$bunfs/root/shop:5047:38)
      at async runMutatePreconditionGuards (/$bunfs/root/shop:5244:36)
      at async <anonymous> (/$bunfs/root/shop:5440:53)
      at async serveCliCore (/$bunfs/root/shop:873:34)
      at async serveCli (/$bunfs/root/shop:1159:30)

Bun v1.3.14 (Linux x64 baseline)
```

stdout was empty (no leak onto stdout — good), exit code 1.

## Expected

A typed structured error on stderr, e.g.
`{"code":"PROGRESS_FD_INVALID","retryable":false,...,"hint":"--progress-fd 99 is not an open file descriptor"}`,
mirroring the existing structured rejections:

```
$ ... --progress-fd 0    -> {"code":"INVALID_FLAG","hint":"--progress-fd requires positive integer"}
$ ... --progress-fd 2    -> {"code":"INVALID_FLAG","hint":"Progress fd must be >= 3"}
$ ... --progress-fd abc  -> {"code":"INVALID_FLAG","hint":"--progress-fd requires positive integer"}
```

The crash occurs on the *first* heartbeat write inside the gate poll loop
(`writeProgressHeartbeatCore` → `waitForGateCore`), i.e. the failure is unhandled in the
hot path rather than validated once at flag-parse time (or trapped per-write).

## Other Mission-2 probes that HELD (no bug)

* `--progress-fd 3` with fd 3 open: all heartbeats go to fd 3, **stdout carries only the
  state frame**, stderr carries only the final `GATE_TIMEOUT` JSON — zero cross-channel
  leakage. ✔
* fd `0`, `1`, `2`, `-1`, `abc` all rejected with structured `INVALID_FLAG` JSON, exit 1. ✔
* Exit 5 `GATE_TIMEOUT` emits latest observed frame (`@...` full snapshot) on stdout with
  **zero token promotion** and structured `GATE_TIMEOUT` JSON on stderr, heartbeats per poll. ✔
* CEL: `FUEL_EXHAUSTED` typed error (exit 1) on 3000-term boolean chain; `matches()`
  unsupported → `INVALID_CEL`; backtracking regex vector unavailable. ✔
* π_pred isolation: `volatile etaMin == 40` converges (retained); noise `reqId == "req_24"`
  on target ord-002 (true value) **never converges** (noise stripped from π_pred); unknown
  field never converges; plaintext-secret probe not needed since noise path confirmed
  stripped (GATE-001 behavior). ✔
* Waiter stampede: 10 concurrent `--until` waiters on same scope → exactly 8 acquire
  slots (exit 5 on timeout), 9th+10th fail fast `WAITER_LIMIT_EXCEEDED` exit 1
  `retryable:true` without blocking (GATE-003). ✔
* Gate/Intent composition order (GATE-004): never-true pred + stale CAS → exit 5 (gate
  composes first, no CAS error); true pred + stale CAS → gate converges then exit 4
  `CAS_CONFLICT` with divergence frame, mutation not executed. ✔
