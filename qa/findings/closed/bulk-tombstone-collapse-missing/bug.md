# BUG: bulk tombstone collapse (`- <prefix>* (<N>)` for N ≥ 16 with zero survivors) never fires — engine re-sends a full snapshot

**Mission:** e2e-window-framer (slot a) — objective item "bulk collapse >=16 + 0 survivors"
**Surfaces:** shop CLI
**Severity:** high — demo Turn 6d's headline compaction saving (`- spam-* (16)` ≈ 4 tokens instead of re-sending 7 entities) is unreachable; the 0.7 promotion cap then floods caller context.

## Doc expectation

- `docs/dyffr.architecture.md` §P2 *Transition Diff Engine → Bulk Collapse*: "Tombstones matching prefix `<prefix>*` collapse to `- <prefix>* (<N>)` when `N ≥ 16` **and** zero surviving entities in the current target state share `<prefix>*`."
- `docs/dyffr.demo.md` Turn 6d: purging `spam-01..spam-16` from an unwindowed 20-order baseline yields exactly:
  ```
  @q9x1z4m8:v7~h1
  - spam-* (16)
  ```
- §P4: delta is promoted to Snapshot only when "Token threshold exceeded: `DeltaTokens >= 0.7 * SnapshotTokens`". With collapse implemented, the 16-purge delta is one line (~4 tokens) versus a ~50+-token snapshot — far below the threshold, so promotion must not happen.

## Actual behavior (repro.sh, deterministic)

Unwindowed baseline over 20 entities (4 `ord-*` + `spam-01..16`), then all 16 `spam-*` purged upstream (zero survivors) with a rev bump so a real fetch occurs:

```
$ T0=YXNe5sS6/ZOC3Yz7Q:v1~fgAA
$ shop orders --since "$T0" --fields status
@YXNe5sS6/ejPYcd1X:v2~fgAA
+ ord-001 status="pending"
+ ord-002 status="pending"
+ ord-003 status="pending"
+ ord-004 status="pending"
...
```

**Expected:** `@<NewState>:v2~fgAA,h1` + `- spam-* (16)`.
**Actual:** full Snapshot (`Scope/` header, `+` re-adds of every surviving entity) — no tombstones emitted at all, neither individual `- spam-XX` lines nor the collapsed form.

## Supporting evidence

- Single tombstones work: deleting one `spam-16` with the same flow emits `@<NewState>:v29~fgAA,h1` + `- spam-16` — so the delta path and tombstone ops are functional; only the ≥16 collapse path is missing.
- 15 deletions with 0 survivors (N=15 < 16, collapse not required) also promote to a full snapshot — consistent with the collapse never running (16 uncollapsed tombstones ≈ 0.9 × snapshot tokens ≥ 0.7 threshold), rather than with a deliberate promotion.
- The baseline `.bin` was present in `$XDG_CACHE_HOME` (`tvcnSEMq5xlLr3L24Vab_A.bin`), so this is not a cache-miss Snapshot fallback.

## Impact

Any bulk purge (spam cleanup, batch cancel) re-transmits the entire surviving collection to every caller instead of a single collapsed tombstone line — precisely the context-blowup `dyffr` exists to prevent.
