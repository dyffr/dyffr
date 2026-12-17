# Field widening never emits `~ <key> +/field <val>` delta ops — always a full Snapshot re-slice, even far below the 0.7× promotion threshold

**Severity:** major

## DOC PREMISE
`docs/dyffr.architecture.md:153` (§ P4 "Field Widening & Subtree Repair"):
> "When `--fields` widens relative to prior `f<Fields>`, newly requested attributes on surviving entities emit as `~ <key> +/field <val>` (promoted to Snapshot if delta tokens $\ge 0.7 \times$ Snapshot). Narrowed fields are omitted without emitting `-`."

Corroborated by the demo, `docs/dyffr.demo.md:126` (Turn 2), where widening to `etaMin` produces a delta op:
> `~ ord-001 +/etaMin 25`

Token estimates are defined at `docs/dyffr.architecture.md:148`:
> "estimated deterministically as `ceil(utf8_bytes / 4)`"

## OBSERVED
With a cached prior token `...:v43~fgAA,h1` (delta-capable: the same-view control poll one step earlier emitted a proper `~ ord-002 /status: "pending"→"packed"` delta), widening `--fields status` → `--fields status,tier` on unchanged upstream state emits a full **Snapshot** with 20 `+ <key> ...` re-slice lines and **zero** `~ ... +/tier ...` ops:

```
$ shop orders --since "$T2" --fields status,tier
@YXNe5sS6/VWR9z2Rn:v43~fgAE
+ ord-001 status="pending" tier="vip"
+ ord-002 status="packed" tier="std"
... (20 '+ ' lines total)
```

Token math per the documented `ceil(utf8_bytes/4)` estimator:
- observed snapshot frame: 787 bytes → 197 tokens; promotion threshold 0.7 × 197 = 138
- hypothetical documented delta frame (header + 20 × `~ <key> +/tier "<val>"`): 488 bytes → 122 tokens
- 122 < 138 → per the docs a **delta** must be emitted, not a Snapshot. Same result in windowed probes (`--after spam-05`: 11 re-slices instead of 11 widening ops) and after real upstream mutations.

## IMPACT
The entire widening feature (demo Turn 2's headline cost-saving behavior) silently degrades to a full re-snapshot of the visible slice. Context-economics promises ("~58 tokens" vs 2,400) collapse for any poll that adds a field; on large slices the widening poll costs ≈ the full cold read instead of the delta-sized widening ops. It also makes the delta/snapshot distinction observable-only for field changes.

## REPRO
`repro.sh` in this directory (sets its own env from W; restores seed db; ~5s).
1. Take token with `--fields status` (full window).
2. Control: mutate `ord-002` via `updateOrder --op-id`, poll `--since` with same fields → verifies delta engine emits `~` ops (baseline + window logic healthy).
3. Poll `--since` again with widened `--fields status,tier` (state unchanged).
4. Assert: frame is `@`-snapshot with ≥20 `+ ` lines and 0 `~ +/tier` ops, while `ceil(bytes/4)` of the hypothetical documented delta frame < 0.7 × snapshot tokens.
Exit 0 = bug reproduced (verified: exits 0). Exit 1 = clean.
