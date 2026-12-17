# BUG: `--since` delta polls are blind to upstream (non-API) entity changes — stale `=` / stale State header, missing transitions

**Mission:** e2e-window-framer (slot a)
**Surfaces:** shop CLI (also reproduced via shop MCP HTTP on a private replica)
**Severity:** critical — every window/delta probe objective (window math, `>`/`<` displacement, off-window delete silence, bulk collapse) is masked; callers silently stop receiving changes.

## Doc expectation

- `docs/dyffr.architecture.md` §P2: **State = BLAKE3(ProtocolVer, CanonicalCBOR(sorted_pi_sync_entities))** — changing a `semantic` field (e.g. `status`) must rotate `State`.
- §P4 *Conditional Sync & Compaction Self-Heal*: `--since` with rotated State emits a **delta** with `~ <key> /a/b: <old>→<new>` transitions (demo Turn 2 emits `>` / `< 1` / `~ ord-001 +/etaMin` after upstream changes).
- §1.2 Orthogonality Invariant 2 / §P4 `fetch`: `dyffr-sdk` passes `ifNoneMatchCas` **only** when `tryFrameUnchanged` is eligible (windowed reads with `--budget`/`cutKey` are explicitly *ineligible*).
- `docs/dyffr.demo.md` Turn 2: upstream changes (spam purge, `ord-004` tier→vip) between turns MUST surface as `>` / `< N` / header rotation on the next `--since` poll.

## Actual behavior

After any entity change written directly to the upstream store (`$W/db/orders.json` — the **only** way to purge `spam-*` or flip `tier` since `updateOrder` has no such args), the next `--since` poll:

1. returns `=` (or a header-only delta) even though `State` rotated,
2. echoes the **old** `State` digest in the delta header,
3. emits **no `~` transition** for in-window changes,
4. prints a spurious `< N>` displacement line.

Root-cause evidence (blackbox): the backend's CAS (`v<rev>` in `backend-state.json`) only increments for mutations through the shop API; file-level upstream writes leave CAS unchanged. The CLI/SDK then short-circuits on a `NotModified`-style equality (CAS matches `--since` CAS) without recomputing/verifying `State`, and windowed reads (where `tryFrameUnchanged` is spec-ineligible) still receive the short-circuit — i.e. `ifNoneMatchCas` is passed outside its eligibility contract.

## Reproduction (also in `repro.sh`, exit 0 = reproduced)

```
$ T0=$(shop orders --fields status,ship,items --budget 75 | sed -n 's/^@\([^ ]*\)$/\1/p')
  # T0 = YXNe5sS6/Dh3Rs5j7:v1~f0AA,cord-002   (window: ord-001, ord-002)
$ # upstream write: ord-001 status pending -> packed  (in-window semantic change)
$ shop orders --since "$T0" --fields status,ship,items --budget 75
=
exit=0
```

**Expected:** `@<NewState>:vN~f0AA,cord-002,h1` + `~ ord-001 /status: "pending"→"packed"` (State MUST rotate; ord-001 is inside the `(,cord-002]` window).
**Actual:** `=` — the caller is told nothing changed.

With a fresh backend revision forced via a no-op `updateOrder` (so CAS differs and a real fetch happens), the delta header still misbehaves for off-window deletions:

```
$ T0=$(shop orders --fields status,ship,items --budget 75)   # baseline v32
$ # upstream: delete spam-02 + no-op updateOrder (rev bump only)
$ shop orders --since "$T0" --fields status,ship,items --budget 75
@qw12Ydbi:v22~f0AA,cord-002,h1      # header echoes the OLD State qw12Ydbi (since-State)
< 1
... 2/5 >ord-002                    # stale total (entity set unchanged), spurious < 1
```

**Expected:** header-only delta with the **new** State digest (off-window delete is silent but rotates State), `< 0`/absent displacement, updated boundary total.

On a **cold cache** (baseline absent) the same read returns the correct fresh Snapshot (`@YXNe5sS6/DGS7zr43:v2~f0AA,cord-004`), proving the backend sees the change and the defect is in the delta/unchanged path (stale re-slice asserted as current).

## Impact

- Callers poll `--since` and receive `=`/stale frames forever after any upstream-driven change (spam purge, tier upgrade, warehouse writes that bypass the shop API) → permanent divergence between caller entity map and backend.
- The demo's Turn 2 / Turn 6d contract (window reveal, displacement, bulk collapse) is unreachable through `--since`.
- Even the spurious `< N>` line is emitted for zero-displacement windows (see `windowed-unchanged-hop-frame`).
