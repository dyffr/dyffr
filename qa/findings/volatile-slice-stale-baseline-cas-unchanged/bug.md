# Volatile field in --fields: slice-equality path serves stale cached values and claims `=` when CAS unchanged

**Severity:** major
**Area:** shop CLI — volatile `--fields` rendering / loaded-baseline slice path

## DOC PREMISE
- `dyffr.architecture.md:64` — "$\pi_{sync}$ ... `volatile` fields appear in `compact` output only when explicitly named in `--fields` (never hashed into `State`, and **when requested, require loaded-baseline view-slice equality** rather than the O(1) `tryFrameUnchanged` shortcut)."
- `dyffr.architecture.md:82` — "`tryFrameUnchanged` is the O(1) fast path ... **returning `null` whenever ... `view.fields` includes any `volatile` attribute**" (i.e. the O(1) unchanged shortcut is ineligible when a volatile field is requested).
- `dyffr.architecture.md:153` — "newly requested attributes on surviving entities emit as `~ <key> +/field <val>`" (value must be the live current entity).
- `dyffr.architecture.md:243` — "read paths fetch live backend state".

## OBSERVED
With `etaMin` (volatile) present in `--fields` and the backend CAS **unchanged**:
1. **(A)** Poll with identical `--fields status,items,etaMin` after every entity's `etaMin` changed 111→222 returns `=` (unchanged). The caller's stored view now claims `etaMin=222`?? No — it claims *nothing changed*, leaving the caller's cached `etaMin=111` as "current" while the live value is 222.
2. **(B)** Field widening `--fields status,items` → `--fields status,items,etaMin` with CAS unchanged emits `~ ord-001 +/etaMin 111` — the **stale cached baseline value** — while the live value is 444 (cross-checked with a cold read showing `etaMin=444`). The emitted frame's CAS matches the live backend, so the caller has no way to detect the stale value.

Repro evidence:
```
baseline token: @YXNe5sS6/ScHRJkzc:v400~flAA,cord-003   (flAA = etaMin in fieldset)
--- poll (same fields incl etaMin, live etaMin 111->222, CAS unchanged) ---
=
BUG A: frame claims unchanged '=' although rendered etaMin slice changed (111->222)
--- widen to etaMin (baseline cached 111, live 444, CAS unchanged) ---
@ScHRJkzc:v404~flAA,cord-003,h1
~ ord-001 +/etaMin 111
...
BUG B2: widening with CAS unchanged emitted STALE cached etaMin=111 instead of live 444
```
When the CAS *does* rotate, the same widening correctly emits the live value (`+/etaMin 55` with live 55), which isolates the defect to the CAS-unchanged path: the implementation takes the O(1)/cached shortcut that `dyffr.architecture.md:82` forbids when `view.fields` includes a volatile attribute, and never reconciles against live state.

## IMPACT
Callers (AI agents) that poll with volatile fields in `--fields` are presented stale volatile data as current, or an `=` that erases real drift. Because `etaMin` is exactly the field the Gate (`--until 'etaMin <= 15'`) evaluates over $\pi_{pred}$, a caller gating on stale eta values mutates at the wrong time.

## REPRO
`repro.sh` in this directory (exits 0 = bug reproduced). Restores `db/orders.json` + `db/backend-state.json` on exit.

## RELATION TO KNOWN FINDINGS
Related to but distinct from `window-delta-stale-upstream` (still reproducing as of 2026-12-14): that finding covers semantic-field upstream edits rendered stale/blind under CAS-unchanged polls in general. This finding is grounded in the *volatile-specific* contract (`architecture.md:82`: `tryFrameUnchanged` must return `null` whenever `view.fields` includes any `volatile` attribute; `:64`: loaded-baseline slice equality mandatory) and covers two behaviors that finding does not: (A) `=` emitted for a volatile-field slice change, and (B) widening emitting a **stale cached value** as a `~ +/etaMin` op while the frame CAS matches live state — an undetectable wrong-value fabrication, not mere staleness blindness.
