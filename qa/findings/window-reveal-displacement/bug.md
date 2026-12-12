# BUG: window reveal renders as snapshot `+` instead of `>`; `< N>` displacement count wrong in several compositions

**Mission:** e2e-window-framer (slot a)
**Surfaces:** shop CLI (same engine serves shop MCP HTTP)
**Severity:** medium — breaks the `(priority, key)` window reveal grammar that the demo and architecture spec mandate; agents can no longer distinguish "entity newly entered my truncated window" from "snapshot re-add".

## Doc expectation

- `docs/dyffr.architecture.md` §P4 *Keyed Window & Pagination*: "**Entities newly entering the window render as `> <key> <attrs>` (never `~`)**. Entities displaced out of the window render as `< <N>` (never `-`)."
- `docs/dyffr.demo.md` Turn 2: `> ord-004 status="pending" ship={...} items={...} etaMin=18` + `< 1` for exactly one displaced entity (`ord-002`).

## Actual behavior (repro.sh, deterministic)

Baseline window `{ord-001, ord-002}` (cut `cord-002`). Upstream: new vip entity `ord-001z` sorts into window position 2 (displacing `ord-002` exactly once). After a CAS bump (rev 1→2) the poll:

```
@b3m4l-2K:v2~f0AA,cord-001z,h1
+ ord-001z items={sku-3={price=3,qty=1}} ship={city="BOS",zip="02102"} status="pending"
< 1
... 2/5 >ord-001z
```

**Expected:** `> ord-001z items={...} ...` (reveal, per P4/demo Turn 2). **Actual:** snapshot-style `+ ord-001z ...` line inside a delta frame.

## Displacement-count miscounts (observed in-session, same engine)

The `< N>` value is not consistently the number of prior-slice entities displaced:

| Scenario | Prior window | Current window | True displaced | Emitted |
|---|---|---|---|---|
| in-session, 5 entities | `{ord-001, ord-004}` | `{ord-001, ord-002}` (ord-002 vip flip) | 1 (ord-004) | `< 3` |
| in-session, 7 entities | `{ord-001, ord-002}` | unchanged | 0 | `< 1` (repeated on every unchanged poll) |
| in-session, 10 entities | `{ord-001, ord-002}` | unchanged | 0 | `< 2` |
| repro.sh minimal seed | `{ord-001, ord-002}` | `{ord-001, ord-001z}` | 1 | `< 1` ✓ |

Emitting a non-zero `< N>` on a completely unchanged window (rows 2–3) directly violates "`< <N>`" = displaced-out-of-window semantics and injects false boundary churn into caller context on **every** poll.

## Impact

- Delta frames are ambiguous: `+` in a delta reads as "entity added to the collection" (snapshot semantics) rather than "entered my truncated view".
- False displacement counts corrupt caller window bookkeeping (agents tracking `--after`/cut keys will mis-size their slices).
