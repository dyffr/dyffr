# BUG: `--repair <prefix>` output token acts as a full-slice `--since` anchor — callers are falsely told they are in sync

**Mission:** e2e-merkle-repair-heal (slot a) — objective item "test --repair <prefix> subtree recovery without setting full-slice anchor"
**Surfaces:** shop CLI (MCP HTTP identical — verified via `_sync.repair` on a private replica)
**Severity:** high — a caller recovering a wiped transcript via subtree repair is silently marked "in sync" while holding only the repaired subtree; the rest of the collection is never re-sent.

## Doc expectation

- `docs/dyffr.architecture.md` §4 *Wire Framing → Repair*: "`--repair <prefix>`: Emits a scoped subtree snapshot under `<Scope>/<State>:<CAS>` **without setting a full-slice anchor** (callers must retain `--have` verification across subsequent `--since` reads)."
- §P4 *Field Widening & Subtree Repair*: "`--repair <prefix>` emits a scoped transition restricted to `<prefix>*` under the full `<Scope>/<State>:<CAS>` header."

## Actual behavior (repro.sh, deterministic)

```
$ shop orders --repair ord-001 --fields status
@YXNe5sS6/7Xc05_fh:v1
+ ord-001 status="pending"
```
Caller now holds exactly 1 of 4 entities. Reusing the repair output token as the next `--since` baseline:

```
$ shop orders --since "YXNe5sS6/7Xc05_fh:v1" --fields status
@7Xc05_fh:v1~fgAA,h1
```

**Expected:** the engine must NOT treat the repair token as a full-slice anchor. The delta (or a snapshot degradation) must re-send the three entities outside the repaired prefix (e.g. `+ ord-002 ...` etc.), or the read must degrade to Snapshot because the token carries no anchor/ViewSig information.
**Actual:** header-only delta asserting the caller is fully in sync — `ord-002/003/004` are never transmitted, no error, exit 0.

## Impact

- Subtree recovery violates its own contract: whatever the caller did NOT repair is silently assumed present.
- Combined with `have-self-heal-cas-shortcut` (mismatched `--have` also ignored), every recovery path in the compaction story converges to "caller believes it is in sync with an incomplete entity map".
