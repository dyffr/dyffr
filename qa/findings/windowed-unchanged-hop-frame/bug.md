# BUG: windowed unchanged poll swallows CAS rotation (bare `=` instead of `=:v<N>`); variants emit hop+1 header-only delta with spurious `< N>`

**Mission:** e2e-window-framer (slot a)
**Surfaces:** shop CLI (same engine serves shop MCP HTTP)
**Severity:** high — the 2-token `=:v3` volatile-rotation contract (demo Turn 3) is broken; callers never learn the backend CAS advanced, which degrades OCC pre-flight and violates the token economics table ("Volatile `CAS` Rotation — 2 tokens `=:v3`").

## Doc expectation

- `docs/dyffr.architecture.md` §P4 *Unchanged*: "Only emitted if `State`, `CAS` (if unchanged), **and rendered View slice** match; **never increments `Hop`**: Identical `CAS` → `=`; Rotated `CAS` (backend bumped version in `volatile`/`noise` fields only) → `=:<NewCAS>`."
- `docs/dyffr.demo.md` Turn 3: with `--budget 75` and widened volatile fields, a pure CAS rotation yields exactly `=:v3` (2 tokens, no hop increment).

## Actual behavior

**Case 1 (deterministic, in `repro.sh`):** windowed read (`--budget 75`, cut `cord-002`), then a no-op `updateOrder` (rotates backend CAS v1→v2, zero semantic change). Poll `--since`:

```
$ T0=YXNe5sS6/hJ1wOm5e:v1~f0AA,cord-002   # baseline, window ord-001 + ord-002
$ shop updateOrder --id ord-004 --status pending --if-state YXNe5sS6/hJ1wOm5e:v1 --op-id noop-x
=:v2                                       # mutation frame confirms CAS rotated, State unchanged
$ shop orders --since "$T0" --fields status,ship,items --budget 75
=
```

**Expected:** `=:v2`. **Actual:** bare `=` — the caller's CAS stays `v1` even though the backend is at `v2`; the rotation is silently swallowed on windowed reads. (Unwindowed reads emit `=:v19` correctly — verified in-session — so the defect is specific to the windowed/budget path.)

**Case 2 (observed in-session, other view compositions):** the same shape instead emits a **header-only delta with Hop incremented** plus a spurious displacement line for a window that displaced nothing:

```
$ T0=YXNe5sS6/Q6rGUPcv:v19~f1AA,cord-004   # fields status,ship,items,etaMin --budget 75
$ # no-op updateOrder ord-002 (CAS v19 -> v20, zero semantic change)
$ shop orders --since "$T0" --fields status,ship,items,etaMin --budget 75
@Q6rGUPcv:v20~f1AA,cord-004,h1
< 3
... 2/5 >ord-004
```

**Expected:** `=:v20` (State identical, slice identical, only CAS rotated). **Actual:** 6+ tokens, `Hop` incremented to `h1` (explicitly forbidden by "never increments Hop"), and `< 3` claims 3 displaced entities while the window (`ord-001`, `ord-004`) is unchanged — zero entities were displaced. The spurious `< N>` also appears on every subsequent unchanged poll (deterministic: `< 1` on a `{ord-001, ord-002}` window, `< 3` on `{ord-001, ord-004}`).

## Impact

- Callers using `=:<CAS>` for cheap polls (the advertised 99.9% token saving) instead get bloated frames or stale CAS.
- The swallowed rotation means a caller holding `v1` keeps polling `=` forever after volatile-only backend bumps; a subsequent `--if-state ...:v1` pre-flight operates on a stale CAS value.
- The bogus `< N>` line injects false "entities left your window" signal into agent contexts every poll.
