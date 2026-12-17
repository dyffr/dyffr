# BUG: `stateful-sqlite` persists nothing — mutations are silently lost and txRev OCC is bypassable across invocations

**Mission:** e2e-sqlite-zero-polyfill (slot d)
**Surfaces:** `/tmp/qa-session/world/bin/stateful-sqlite` (CLI + stdio MCP)
**Severity:** critical — the "stateful" engine has no durable state; OCC/durability/linearizability all broken across processes.

## Doc expectation

- `docs/dyffr.project-structure.md`: `examples/stateful-sqlite` — "Native `bun:sqlite` epoch snapshots + ViewSig OCC" (a real SQLite database backs `txRev`).
- `docs/dyffr.architecture.md` §5.2 *Stateless MCP Rule*: "…all state persists … so Streamable HTTP replicas and **restarted stdio servers remain consistent**."
- `docs/test-plan.json` `E2E-SQLITE-001`: preconditions "Temp SQLite DB …"; steps include committing `completeTask` and later reads observing the committed state.
- Mission `e2e-sqlite-zero-polyfill` itself: "**Break SQLite txRev OCC** across CLI + stdio MCP".

## Actual behavior

Every process invocation starts from the embedded seed with `txRev = v1`. Mutations report
`exit 0` with a rotated CAS (`v2`) but **no SQLite (or any) file is ever created** — not under
`$XDG_STATE_HOME`, `$XDG_CACHE_HOME`, `$W/db`, nor for candidate envs (`SQLITE_URL`,
`SQLITEURL`, `DYFFR_QA_DB` as file or dir, `DYFFR_SQLITE`, `DYFFR_QA_SQLITE` — all probed,
none produced a file). The next invocation cannot see the commit, and its `txRev` is back to
`v1`.

Consequences:
1. **Durability broken:** committed mutations vanish after process exit (CLI) or server restart (stdio MCP).
2. **txRev OCC bypass:** a caller holding the *stale* `oS0XYML7/YEfNgY-l:v1` token (obtainable from any earlier snapshot) is accepted on every fresh invocation, because actual CAS is always re-seeded to `v1`. Two writers can both "commit" against the same `if_state` — a lost-update that OCC exists to prevent.
3. Within a single long-lived stdio session OCC *does* work (stale tokens rejected with `CAS_CONFLICT`), which confirms the CAS check is wired correctly but only ever evaluated against the per-process in-memory DB.

### Evidence

```
$ stateful-sqlite tasks                       -> @oS0XYML7/YEfNgY-l:v1 (task-1 open)
$ stateful-sqlite completeTask --id task-1 --if-state 'oS0XYML7/YEfNgY-l:v1'
@oS0XYML7/D8TpbvOz:v2
+ task-1 state="done" ...                     exit=0            <-- commit "succeeded"
$ ls $XDG_STATE_HOME $XDG_CACHE_HOME $W/db    -> no new files (no sqlite db anywhere)
$ stateful-sqlite tasks                       -> @oS0XYML7/YEfNgY-l:v1 (task-1 OPEN again, CAS reset to v1)
$ stateful-sqlite completeTask --id task-2 --if-state 'oS0XYML7/YEfNgY-l:v1'   <-- STALE token
@oS0XYML7/YEfNgY-l:v2 ...                     exit=0            <-- accepted, no CAS_CONFLICT
```

stdio MCP in a fresh session likewise reports the seed `v1` with `task-1 state="open"`
after a prior session committed `task-1 done` at `v2`.

(For contrast, the in-session behavior is correct: stale `v1` after an in-session commit →
`isError:true, _meta.outcome:"CONFLICT", CAS_CONFLICT expected v1 actual v2`.)

Zero-polyfill checks that DID hold (see `done/e2e-sqlite-zero-polyfill/notes.txt`):
forbidden CLI flags (`--until/--timeout/--progress-fd/--op-id/--have/--repair`) → exit 1
`CAPABILITY_DISABLED`; forbidden MCP `_sync` keys (until/timeout/op_id/have/repair, unknown
keys, non-object `_sync`) → `CAPABILITY_DISABLED`/`INVALID_SYNC_ARG`; zero `.bin` artifacts;
`HIDDEN_TARGET` (exit 4, empty stdout) and `SCOPE_MISMATCH` (exit 4, empty stdout) guards work.

## Repro

`repro.sh` uses a fresh mktemp XDG pair, commits `task-1`, verifies exit 0, then checks
persistence and stale-token acceptance. Exits **0** when the bug is reproduced (state lost /
stale token accepted), **1** when state persists.

## Impact

No durability; OCC is theater across process boundaries; any old snapshot token authorizes a
fresh mutation. Restarted stdio servers and concurrent CLI callers linearize against
independent histories.
