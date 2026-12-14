# conflict-divergence-frame-viewsig-window-leak

**Severity:** major

## DOC PREMISE
- `dyffr.demo.md:152-156` (Turn 4a): a caller holding a truncated ViewSig (`...~f9c2,cord-004,h1`) that attempts to touch `ord-003` (outside the cut) gets `exit 4 ... {"code":"HIDDEN_TARGET",...}` — entities beyond the cut are *hidden* from this caller.
- `dyffr.architecture.md:163` (§P4 OCC step 1): "When `ViewSig` carries `f<Fields>`/`d<Fields4>`, `a<AfterKey>`, or `c<CutKey>` ... window containment of `targetKey` ... are checked statelessly via `dyffr-viewsig` (`FIELD_MASKED` / `HIDDEN_TARGET`)".
- `dyffr.architecture.md:133`: "Off-window mutations (entities remaining strictly outside both previous and current windows—including deletions of entities never transmitted to the caller) are suppressed from delta ops".
- `dyffr.architecture.md:184` (Outcome Lattice): exit `4` = "Divergence Frame (`@...` + diff **from expected**) on `CAS_CONFLICT`" — i.e. a diff against *the caller's own expected (windowed) baseline*, not a global snapshot.

## OBSERVED
Caller holds a legitimate, unmodified windowed token `YXNe5sS6/ZdVKP7kL:v1~cord-001` (budget-cut, never saw ord-003/ord-004/spam-*). Upstream writer mutates ord-001 and ord-004; caller's mutation on ord-001 hits CAS_CONFLICT:

```
$ shop orders --budget 60          # -> @YXNe5sS6/ZdVKP7kL:v1~cord-001
$ shop updateOrder --id ord-001 --status canceled --if-state "$tok" --op-id op-dv1
# exit 4, stdout:
@YXNe5sS6/tkNKPHtA:v2
+ ord-001 ... status="shipped" ...
+ ord-002 ...
+ ord-003 ...          <-- BEYOND caller's ,cord-001 cut
+ ord-004 ... status="canceled" ...   <-- BEYOND cut + upstream change
+ spam-01 ... + spam-16 ...           <-- entities NEVER transmitted to this caller
# stderr: {"code":"CAS_CONFLICT","expected":"v1","actual":"v2"}
```

The "divergence frame" is a **full 20-entity snapshot with no ViewSig trailer** instead of a diff against the caller's windowed expected slice. The guard correctly validated `targetKey` (in-window), but the conflict frame path skips ViewSig window containment entirely.

## IMPACT
Any caller that ever receives a CAS_CONFLICT (a routine, guaranteed event under OCC) is handed a complete snapshot of the collection — including entities the ViewSig promised were hidden and off-window upstream mutations. This defeats the truncation/visibility boundary (context-economics and privacy properties of the cut) through a legitimate error path; no forged trailer needed. Distinct from the known `viewsig-forged-trailer-bypass`: here the caller presents a pristine token and the server-side conflict path leaks.

## REPRO
`repro.sh` in this dir (exit 0 = bug reproduced): resets world, takes a budget-windowed token, bumps rev upstream, conflicts, greps the exit-4 stdout frame for out-of-cut entities (`ord-004`, `spam-01`).
